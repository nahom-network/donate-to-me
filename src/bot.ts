import type {
  Env,
  InlineButton,
  PendingCheckout,
  Session,
  TgCallback,
  TgMessage,
  TgPreCheckoutQuery,
  TgUpdate,
  TgWidgetQuery,
} from "./types";
import {
  GATEWAYS,
  PENDING_TTL_SECONDS,
  parseAmounts,
  parseStarAmounts,
  type Gateway,
} from "./constants";
import {
  answerCallback,
  answerPreCheckoutQuery,
  answerWidgetQuery,
  deleteMessage,
  editMessageText,
  editMessageWidgetData,
  sendChatAction,
  sendInvoice,
  sendMessage,
  sendMessageGetId,
  sendPhoto,
  sendRichMessage,
  sendWidget,
} from "./telegram";
import {
  PICKER_CAPTION,
  pickerState,
  renderAmountPicker,
  type PickerState,
} from "./widgets";
import { paymentClient, type CheckoutResult } from "./payment";
import { sendCelebration, sendFailure, sendHallOfFame, tryAgainKeyboard } from "./cards";
import {
  claimUpdate,
  clearPending,
  deleteCheckoutMessage,
  getPending,
  pendingKey,
  readPending,
  sessionKey,
} from "./session";
import {
  getDonationBySession,
  getSuggestedPhones,
  getUserPhones,
  hideUserPhone,
  markDonationCompleted,
  markDonationExpired,
  recordUser,
  recordUserPhone,
  toggleUserPhoneHidden,
  upsertDonation,
  type SavedPhone,
  type SuggestedPhone,
} from "./db";
import {
  errorMessage,
  escapeHtml,
  formatEtb,
  formatPhone,
  gatewayLabel,
  phoneMatchesGateway,
} from "./util";

export async function handleUpdate(
  update: TgUpdate,
  env: Env,
  origin?: string,
): Promise<void> {
  try {
    if (
      update.update_id !== undefined &&
      !(await claimUpdate(env, update.update_id))
    ) {
      return;
    }
    if (update.callback_query) {
      await recordUser(env, update.callback_query.from);
      await onCallback(update.callback_query, env);
    } else if (update.message) {
      await recordUser(env, update.message.from);
      await onMessage(update.message, env, origin);
    } else if (update.widget_query) {
      await recordUser(env, update.widget_query.from);
      await onWidgetQuery(update.widget_query, env);
    } else if (update.pre_checkout_query) {
      await recordUser(env, update.pre_checkout_query.from);
      await onPreCheckoutQuery(update.pre_checkout_query, env);
    }
  } catch (error) {
    console.error(
      "Update processing failed",
      JSON.stringify({
        updateId: update.update_id,
        error: errorMessage(error),
      }),
    );
    const chatId =
      update.callback_query?.message?.chat.id ??
      update.message?.chat.id ??
      update.widget_query?.chat?.id ??
      update.widget_query?.from.id;
    if (!chatId) return;
    // Never let a failed notification escape: that would make the Worker
    // return 500 and trigger another Telegram retry for the same update.
    try {
      await sendMessage(
        env,
        chatId,
        "I couldn’t finish that request. Please send /donate and try again.",
      );
    } catch (notifyError) {
      console.error("Could not notify user", errorMessage(notifyError));
    }
  }
}

async function onMessage(message: TgMessage, env: Env, origin?: string) {
  const chatId = message.chat.id;
  const userId = message.from?.id;
  const messageText = message.text?.trim() ?? "";
  const name = message.from?.first_name
    ? `, ${escapeHtml(message.from.first_name)}`
    : "";
  const command = /^\/([a-z]+)(?:@\w+)?(?:\s|$)/i
    .exec(messageText)?.[1]
    ?.toLowerCase();

  // Telegram delivers paid Stars invoices as a message with successful_payment.
  if (message.successful_payment) return handleStarsPayment(message, env);

  // Phone sharing and reply keyboards only work in a direct chat. The public
  // hall of fame is the one command that also works in groups.
  if (message.chat.type && message.chat.type !== "private") {
    if (isHallOfFameCommand(command)) return showHallOfFame(chatId, env);
    return sendMessage(
      env,
      chatId,
      "I can only take donations in a private chat. Open a direct chat with me and send /donate.",
    );
  }

  if (message.contact) return handleContact(message, env);

  if (command === "cancel" || messageText.toLowerCase() === "cancel") {
    return cancelDonation(env, chatId, userId);
  }

  if (isHallOfFameCommand(command)) return showHallOfFame(chatId, env);

  if (command === "start") {
    await resetPending(env, chatId, userId);
    // A shared Hall of Fame link lands here as /start fame.
    if (startPayload(messageText) === "fame") {
      return showHallOfFame(chatId, env);
    }
    const caption =
      `Selam${name}! 👋\n\n` +
      `This bot lets you support me with a secure donation via Telebirr, M-Pesa, or CBE Birr, or with Telegram Stars.\n\n` +
      `Tap <b>Donate</b> to choose an amount and payment method.`;
    try {
      return await sendPhoto(
        env,
        chatId,
        startImageUrl(env, origin),
        caption,
        startKeyboard(),
      );
    } catch (error) {
      // Never let a missing/unsupported image block /start.
      console.error("Could not send start photo", errorMessage(error));
      return sendMessage(env, chatId, caption, startKeyboard());
    }
  }
  if (command === "donate") {
    await resetPending(env, chatId, userId);
    // Widget first; the inline keyboard stays as the fallback.
    if (await sendAmountPicker(env, chatId)) return;
    return sendMessage(
      env,
      chatId,
      "Choose a donation amount in ETB:",
      amountKeyboard(env),
    );
  }
  if (command === "stars") {
    await resetPending(env, chatId, userId);
    return showStarsAmounts(env, chatId);
  }
  if (command === "status") {
    return showStatus(chatId, userId, env);
  }
  if (command === "phones" || command === "suggestions") {
    if (!userId) {
      return sendMessage(
        env,
        chatId,
        "I couldn’t identify this Telegram account. Open a direct chat with me.",
      );
    }
    return showPhones(env, chatId, userId);
  }
  if (command === "help") {
    return sendMessage(
      env,
      chatId,
      "Use /donate to pick an amount and payment method. Next, reply to the prompt with the mobile number registered with your Telebirr, M-Pesa, or CBE Birr account so the payment request can be sent. Use /stars to donate with Telegram Stars instead. Use /status to check the result, /halloffame to see the top donors, /phones to show or hide your saved numbers, or /cancel to stop.",
    );
  }

  // While a checkout is waiting for a phone number, a plain message is the
  // number (or a typo).
  if (userId) {
    const pending = await getPending(env, userId);
    if (pending) {
      const phone = normalizeEthiopianPhone(messageText, pending.gateway);
      // The phone message has served its purpose; remove it (this also keeps
      // the number out of the chat history).
      if (message.message_id) {
        await deleteMessage(env, chatId, message.message_id);
      }
      if (phone) return completeCheckout(env, chatId, userId, pending, phone);
      return promptForPhone(
        env,
        chatId,
        userId,
        pending,
        `That doesn’t look like ${phoneHint(pending.gateway)}. Reply with ${phoneHint(pending.gateway)}, e.g. <code>${phoneExample(pending.gateway)}</code>.`,
      );
    }
  }

  return sendMessage(
    env,
    chatId,
    "Send /donate to support me, or /status to check your latest checkout.",
  );
}

function amountKeyboard(env: Env) {
  const amounts = parseAmounts(env.DONATION_AMOUNTS);

  const rows: InlineButton[][] = [];
  for (let i = 0; i < amounts.length; i += 2) {
    rows.push(
      amounts.slice(i, i + 2).map((amount) => ({
        text: `${amount} ETB`,
        callback_data: `amount:${amount}`,
        style: "primary",
      })),
    );
  }
  rows.push([{ text: "Cancel", callback_data: "cancel", style: "danger" }]);
  return { inline_keyboard: rows };
}

function startKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "Donate 🫴", callback_data: "donate", style: "success" }],
      [{ text: "⭐ Pay with Stars", callback_data: "stars", style: "primary" }],
      [
        {
          text: "Open source on GitHub",
          url: "https://github.com/nahom-network/donate-to-me",
          style: "primary",
        },
      ],
    ] satisfies InlineButton[][],
  };
}

/** Public origin used for the start image served by Workers Static Assets. */
function publicOrigin(env: Env): string {
  const configured = env.WEBHOOK_URL?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      /* fall through to the default */
    }
  }
  return "https://donate-to-me.nahom-network.workers.dev";
}

/** Optional START_IMAGE_URL override; falls back to the bundled sticker. */
function startImageUrl(env: Env, origin?: string): string {
  const configured = env.START_IMAGE_URL?.trim();
  return configured || `${origin ?? publicOrigin(env)}/sticker.webp`;
}

async function onCallback(query: TgCallback, env: Env) {
  const chatId = query.message?.chat.id;
  const messageId = query.message?.message_id;
  const data = query.data ?? "";

  // Saved-phone suggestions arrive from rich message buttons as ordinary
  // callback queries. Handle them before the generic answer so "Don't suggest"
  // can show its own toast.
  const phoneAction = /^phone:(use|hide|toggle):(251\d{9})$/.exec(data);
  if (phoneAction && chatId) {
    const action = phoneAction[1] as "use" | "hide" | "toggle";
    await answerCallback(
      env,
      query.id,
      action === "hide"
        ? "Won’t suggest that number again."
        : action === "toggle"
          ? "Updated."
          : undefined,
    );
    return onPhoneAction(
      env,
      chatId,
      query.from.id,
      action,
      phoneAction[2],
      messageId,
    );
  }

  // Answering an old button can fail ("query is too old"); that must not stop
  // the rest of the checkout flow.
  await answerCallback(env, query.id);
  if (!chatId || !query.data) return;

  // Inline keyboards exist in groups, but the phone step needs a private chat.
  const chatType = query.message?.chat.type;
  if (chatType && chatType !== "private") {
    return sendMessage(
      env,
      chatId,
      "I can only take donations in a private chat. Open a direct chat with me and send /donate.",
    );
  }

  const userId = query.from.id;

  if (query.data === "cancel") {
    return cancelDonation(env, chatId, userId, messageId);
  }

  if (query.data === "stars") {
    await resetPending(env, chatId, userId);
    if (query.message?.photo && messageId) {
      await deleteMessage(env, chatId, messageId);
      return showStarsAmounts(env, chatId);
    }
    return showStarsAmounts(env, chatId, messageId);
  }

  const starsMatch = /^stars:(\d{1,6})$/.exec(query.data);
  if (starsMatch) {
    return startStarsInvoice(
      env,
      chatId,
      userId,
      Number(starsMatch[1]),
      messageId,
    );
  }

  if (query.data === "donate" || query.data === "back") {
    await resetPending(env, chatId, userId);
    const text = "Choose a donation amount in ETB:";
    // A widget can't be edited into another widget and has no inline keyboard,
    // so it replaces the message it came from instead of editing it.
    if (await sendAmountPicker(env, chatId)) {
      if (messageId) await deleteMessage(env, chatId, messageId);
      return;
    }
    // The start screen is a photo, and editMessageText cannot edit photo
    // messages. Replace it with a fresh text message for the amount list.
    if (query.message?.photo && messageId) {
      await deleteMessage(env, chatId, messageId);
      return sendMessage(env, chatId, text, amountKeyboard(env));
    }
    if (messageId) {
      return editMessageText(env, chatId, messageId, text, amountKeyboard(env));
    }
    return sendMessage(env, chatId, text, amountKeyboard(env));
  }

  if (query.data === "status") {
    return showStatus(chatId, userId, env);
  }

  const amountMatch = /^amount:(\d{1,6})$/.exec(query.data);
  if (amountMatch) {
    const amount = Number(amountMatch[1]);
    if (amount < 1 || amount > 100000) {
      return sendMessage(env, chatId, "That amount isn’t available.");
    }
    const rows: InlineButton[][] = GATEWAYS.map((gateway) => [
      {
        text: gatewayLabel(gateway),
        callback_data: `gateway:${amount}:${gateway}`,
        style: gateway === "telebirr" ? "success" : "primary",
      },
    ]);
    rows.push([
      { text: "← Back", callback_data: "back", style: "success" },
      { text: "Cancel", callback_data: "cancel", style: "danger" },
    ]);
    const text = `You chose <b>${formatEtb(amount)}</b>. Select how you’d like to pay:`;
    // Replace the amount message instead of leaving it in the chat.
    if (messageId) {
      return editMessageText(env, chatId, messageId, text, {
        inline_keyboard: rows,
      });
    }
    return sendMessage(env, chatId, text, { inline_keyboard: rows });
  }

  const checkoutMatch = /^gateway:(\d{1,6}):(telebirr|mpesa|cbe)$/.exec(
    query.data,
  );
  if (!checkoutMatch) {
    return sendMessage(
      env,
      chatId,
      "That button is out of date. Send /donate to start a fresh checkout.",
    );
  }

  const amount = Number(checkoutMatch[1]);
  const gateway = checkoutMatch[2] as Gateway;
  if (amount < 1 || amount > 100000) {
    return sendMessage(env, chatId, "That amount isn’t available.");
  }

  // The payment API needs the payer's phone number to send the payment
  // request. Remember the choice briefly and ask for it; the normalized
  // number is saved with the donation row once the checkout is created.
  const pending: PendingCheckout = {
    amount,
    gateway,
    createdAt: Date.now(),
  };

  // The amount/gateway message has served its purpose.
  if (messageId) await deleteMessage(env, chatId, messageId);

  return promptForPhone(
    env,
    chatId,
    userId,
    pending,
    phonePromptText(gateway, amount),
    true,
  );
}

/** A tap on a saved-number button in the suggestion rich message or /phones. */
async function onPhoneAction(
  env: Env,
  chatId: number,
  userId: number,
  action: "use" | "hide" | "toggle",
  phone: string,
  messageId?: number,
) {
  // Suggestions are private-chat only, like every other donation step.
  if (chatId !== userId) {
    return sendMessage(
      env,
      chatId,
      "Open a direct chat with me and send /donate.",
    );
  }

  if (action === "toggle") {
    const hidden = await toggleUserPhoneHidden(env, userId, phone);
    if (hidden === null) {
      return sendMessage(
        env,
        chatId,
        "That saved number is no longer in your list. Send /phones to see your current numbers.",
      );
    }
    if (messageId) {
      await showPhones(env, chatId, userId, messageId);
    }
    return;
  }

  if (action === "hide") {
    await hideUserPhone(env, userId, phone);
    if (messageId) await deleteMessage(env, chatId, messageId);
    const pending = await getPending(env, userId);
    const nextId = pending
      ? await sendPhoneSuggestions(env, chatId, userId, pending.gateway)
      : undefined;
    await updateSuggestionMessageId(env, userId, nextId);
    return;
  }

  const pending = await getPending(env, userId);
  if (!pending) {
    if (messageId) await deleteMessage(env, chatId, messageId);
    return sendMessage(
      env,
      chatId,
      "That checkout expired. Send /donate to start a new one.",
    );
  }
  if (!phoneMatchesGateway(phone, pending.gateway)) {
    return sendMessage(
      env,
      chatId,
      `That number doesn’t match ${gatewayLabel(pending.gateway)}. Reply with ${phoneHint(pending.gateway)}, e.g. <code>${phoneExample(pending.gateway)}</code>.`,
    );
  }
  // completeCheckout removes the saved suggestion card recorded on pending.
  const withCard: PendingCheckout = messageId
    ? { ...pending, suggestionMessageId: pending.suggestionMessageId ?? messageId }
    : pending;
  return completeCheckout(env, chatId, userId, withCard, phone);
}

/** Keep the stored pending checkout pointing at the current suggestion card. */
async function updateSuggestionMessageId(
  env: Env,
  userId: number,
  messageId: number | undefined,
): Promise<void> {
  const pending = await getPending(env, userId);
  if (!pending) return;
  const updated: PendingCheckout = { ...pending };
  if (messageId) updated.suggestionMessageId = messageId;
  else delete updated.suggestionMessageId;
  await env.SESSIONS.put(pendingKey(userId), JSON.stringify(updated), {
    expirationTtl: PENDING_TTL_SECONDS,
  });
}

/**
 * Send the amount picker as an HTML widget. Returns the message id, or
 * `undefined` when the API, the client or the HTML refuses it, so the caller
 * can fall back to the inline keyboard.
 */
async function sendAmountPicker(
  env: Env,
  chatId: number,
): Promise<number | undefined> {
  const amounts = parseAmounts(env.DONATION_AMOUNTS);
  try {
    return await sendWidget(env, chatId, renderAmountPicker(amounts), {
      caption: PICKER_CAPTION,
      chatData: pickerState({ s: "a" }),
      allowQueries: true,
    });
  } catch (error) {
    console.warn(
      "Widget picker rejected, using the inline keyboard",
      errorMessage(error),
    );
    return undefined;
  }
}

async function setPickerState(
  env: Env,
  chatId: number,
  messageId: number,
  state: PickerState,
): Promise<void> {
  await editMessageWidgetData(env, chatId, messageId, pickerState(state));
}

/**
 * A tap inside the amount picker. Telegram drops a query left unanswered for
 * 15 seconds, and the widget only learns the new screen from `chat_data`, so
 * answer first and push the state second. `data` is untrusted: every amount
 * and gateway is re-validated here.
 */
async function onWidgetQuery(query: TgWidgetQuery, env: Env) {
  const userId = query.from.id;
  const chatId = query.chat?.id ?? userId;
  const messageId = query.message_id;
  const data = query.data ?? "";

  // Donations are private-chat only (the phone step needs a direct chat), and
  // the message id is the only place this widget's state can be changed.
  if (!messageId || chatId !== userId) {
    return answerWidgetQuery(
      env,
      query.id,
      "Open a direct chat with me and send /donate.",
    );
  }

  if (data === "cancel") {
    await answerWidgetQuery(env, query.id, "Cancelled.");
    // The card stays and turns into its cancelled screen; only the phone
    // prompt is removed.
    await cancelPending(env, chatId, userId, messageId);
    return;
  }

  if (data === "back") {
    await answerWidgetQuery(env, query.id);
    // Leaving the gateway step abandons that choice: drop the pending checkout
    // and its ForceReply so a later phone reply can't pay the old amount.
    await resetPending(env, chatId, userId, messageId);
    return setPickerState(env, chatId, messageId, { s: "a" });
  }

  const amountMatch = /^amount:(\d{1,6})$/.exec(data);
  if (amountMatch) {
    const amount = Number(amountMatch[1]);
    if (!parseAmounts(env.DONATION_AMOUNTS).includes(amount)) {
      await answerWidgetQuery(env, query.id, "That amount isn’t available.");
      await resetPending(env, chatId, userId, messageId);
      return setPickerState(env, chatId, messageId, { s: "a" });
    }
    await answerWidgetQuery(env, query.id);
    await resetPending(env, chatId, userId, messageId);
    return setPickerState(env, chatId, messageId, { s: "g", a: amount });
  }

  const gatewayMatch = /^gateway:(\d{1,6}):(telebirr|mpesa|cbe)$/.exec(data);
  if (!gatewayMatch) {
    return answerWidgetQuery(env, query.id, "That button is out of date.");
  }

  const amount = Number(gatewayMatch[1]);
  const gateway = gatewayMatch[2] as Gateway;
  if (!parseAmounts(env.DONATION_AMOUNTS).includes(amount)) {
    await answerWidgetQuery(env, query.id, "That amount isn’t available.");
    await resetPending(env, chatId, userId, messageId);
    return setPickerState(env, chatId, messageId, { s: "a" });
  }

  // A widget has no text input, so the phone number is still collected in the
  // chat: the widget reports that the prompt was sent and the ForceReply below
  // does the rest, exactly like the inline-keyboard flow.
  await answerWidgetQuery(env, query.id);
  await resetPending(env, chatId, userId, messageId);
  // Send the prompt before showing the "reply below" screen: the card's Cancel
  // button must never be visible while there is nothing to cancel.
  await promptForPhone(
    env,
    chatId,
    userId,
    { amount, gateway, createdAt: Date.now(), widgetMessageId: messageId },
    phonePromptText(gateway, amount),
    true,
  );
  return setPickerState(env, chatId, messageId, { s: "p", a: amount, g: gateway });
}

async function handleContact(message: TgMessage, env: Env) {
  const chatId = message.chat.id;
  const userId = message.from?.id;
  const contact = message.contact!;
  if (!userId) {
    return sendMessage(
      env,
      chatId,
      "I couldn’t identify this Telegram account. Send /donate to start again.",
    );
  }

  // Never leave a contact card (or someone else's number) in the chat.
  if (message.message_id) {
    await deleteMessage(env, chatId, message.message_id);
  }

  const pending = await getPending(env, userId);
  if (!pending) {
    return sendMessage(
      env,
      chatId,
      "Thanks! There’s no donation in progress right now. Send /donate to start one.",
      removeKeyboard(),
    );
  }

  if (contact.user_id !== undefined && contact.user_id !== userId) {
    return promptForPhone(
      env,
      chatId,
      userId,
      pending,
      "Please share your own phone number, not someone else’s. Reply with your number.",
    );
  }

  const phone = normalizeEthiopianPhone(contact.phone_number, pending.gateway);
  if (!phone) {
    return promptForPhone(
      env,
      chatId,
      userId,
      pending,
      `That number doesn’t match ${phoneHint(pending.gateway)}. Reply with it instead, e.g. <code>${phoneExample(pending.gateway)}</code>.`,
    );
  }

  return completeCheckout(env, chatId, userId, pending, phone);
}

async function completeCheckout(
  env: Env,
  chatId: number,
  userId: number,
  pending: PendingCheckout,
  phone: string,
) {
  // The ForceReply prompt and the saved-number card are no longer needed.
  if (pending.promptMessageId) {
    await deleteMessage(env, chatId, pending.promptMessageId);
  }
  if (pending.suggestionMessageId) {
    await deleteMessage(env, chatId, pending.suggestionMessageId);
  }

  if (Date.now() - pending.createdAt > PENDING_TTL_SECONDS * 1000) {
    await clearPending(env, userId);
    return sendMessage(
      env,
      chatId,
      "That donation session expired. Send /donate to start again.",
      removeKeyboard(),
    );
  }

  await clearPending(env, userId);
  // A typing indicator beats a "creating..." message that would need deleting.
  void sendChatAction(env, chatId, "typing");

  const payment = paymentClient(env);
  let checkout: CheckoutResult;
  try {
    checkout = await payment.createCheckout({
      productId: env.JAMI_PRODUCT_ID,
      amount: pending.amount * 100,
      // The payment API requires an email on the customer record. Telegram
      // users don't have one here, so use a stable per-user placeholder
      // (donate_to_me_bot.t.me is reserved). The phone is the real payment number.
      customer: {
        email: `tg${userId}@donate_to_me_bot.t.me`,
        phone,
        externalId: String(userId),
      },
      gateway: pending.gateway,
    });
  } catch (error) {
    console.error(
      "Checkout creation failed",
      JSON.stringify({
        userId,
        gateway: pending.gateway,
        error: errorMessage(error),
      }),
    );
    return sendMessage(
      env,
      chatId,
      "We couldn’t start that checkout. Check the number and try again, or send /donate to restart.",
      removeKeyboard(),
    );
  }

  // Save the number so future checkouts can offer it as a suggestion.
  await recordUserPhone(env, userId, phone);

  if ("orderId" in checkout) {
    await upsertDonation(env, {
      userId,
      sessionId: checkout.sessionId,
      amountMinor: pending.amount * 100,
      gateway: pending.gateway,
      status: "completed",
      orderId: checkout.orderId,
      completedAt: Date.now(),
      phone,
    });
    await sendCelebration(
      env,
      chatId,
      {
        amount: pending.amount,
        gateway: pending.gateway,
        reference: checkout.orderId,
      },
      `Thank you! Your ${formatEtb(pending.amount)} donation was completed. Reference: ${checkout.orderId}`,
    );
    return;
  }

  const session: Session = {
    sessionId: checkout.sessionId,
    amountMinor: pending.amount * 100,
    createdAt: Date.now(),
    phone,
    widgetMessageId: pending.widgetMessageId,
  };
  const saveSession = () =>
    env.SESSIONS.put(sessionKey(userId), JSON.stringify(session), {
      expirationTtl: 86400,
    });

  await saveSession();

  await upsertDonation(env, {
    userId,
    sessionId: checkout.sessionId,
    amountMinor: pending.amount * 100,
    gateway: pending.gateway,
    status: "pending",
    phone,
  });

  let messageId: number | undefined;
  if (checkout.mode === "redirect" && checkout.checkoutUrl) {
    messageId = await sendMessageGetId(
      env,
      chatId,
      `Your ${formatEtb(pending.amount)} donation checkout is ready.\n\nPay with <b>${gatewayLabel(pending.gateway)}</b> on the secure payment page, then check the result here.`,
      {
        inline_keyboard: [
          [
            {
              text: "Open secure checkout",
              url: checkout.checkoutUrl,
              style: "success",
            },
          ],
          [
            {
              text: "I’ve paid — check status",
              callback_data: "status",
              style: "success",
            },
          ],
        ] satisfies InlineButton[][],
      },
    );
  } else {
    messageId = await sendMessageGetId(
      env,
      chatId,
      `Approve the ${formatEtb(pending.amount)} request on your phone, then check the result here.`,
      {
        inline_keyboard: [
          [
            {
              text: "I’ve paid — check status",
              callback_data: "status",
              style: "success",
            },
          ],
        ] satisfies InlineButton[][],
      },
    );
  }

  // Remember the prompt so a webhook can edit it into the final result.
  if (messageId) {
    session.checkoutMessageId = messageId;
    await saveSession();
  }
}

/**
 * Drop any pending gateway choice along with the two messages it owns: the
 * ForceReply phone prompt and the amount-picker card. Returns the message ids
 * that were deleted, so a caller holding another id can avoid deleting twice.
 * `keepMessageId` protects a card that is being redrawn instead of discarded.
 */
async function resetPending(
  env: Env,
  chatId: number,
  userId: number | undefined,
  keepMessageId?: number,
): Promise<number[]> {
  if (!userId) return [];
  const pending = await readPending(env, userId);
  const deleted: number[] = [];
  for (const id of [
    pending?.promptMessageId,
    pending?.suggestionMessageId,
    pending?.widgetMessageId,
  ]) {
    if (!id || id === keepMessageId) continue;
    if (await deleteMessage(env, chatId, id)) deleted.push(id);
  }
  await clearPending(env, userId);
  return deleted;
}

/**
 * Abandon the checkout: delete the ForceReply phone prompt, turn the picker
 * card into its cancelled screen and clear the pending state. Returns the id of
 * the card that was updated, if any, so callers don't add a second "Cancelled"
 * message next to it.
 */
async function cancelPending(
  env: Env,
  chatId: number,
  userId: number | undefined,
  cardId?: number,
): Promise<number | undefined> {
  if (!userId) return undefined;
  const pending = await readPending(env, userId);
  if (pending?.promptMessageId) {
    await deleteMessage(env, chatId, pending.promptMessageId);
  }
  if (pending?.suggestionMessageId) {
    await deleteMessage(env, chatId, pending.suggestionMessageId);
  }
  await clearPending(env, userId);

  const target = cardId ?? pending?.widgetMessageId;
  if (!target) return undefined;
  await setPickerState(env, chatId, target, { s: "c" });
  return target;
}

async function cancelDonation(
  env: Env,
  chatId: number,
  userId: number | undefined,
  messageId?: number,
) {
  const card = await cancelPending(env, chatId, userId);
  // The card says "Cancelled" now; only clean up the button that started this
  // when it is a different message (the inline-keyboard flow has no card).
  if (messageId && messageId !== card) {
    return editMessageText(
      env,
      chatId,
      messageId,
      "Cancelled. Send /donate whenever you want to donate.",
      { inline_keyboard: [] },
    );
  }
  if (card) return;
  return sendMessage(
    env,
    chatId,
    "Cancelled. Send /donate whenever you want to donate.",
    removeKeyboard(),
  );
}

function normalizeEthiopianPhone(
  input: string,
  gateway: Gateway,
): string | null {
  let digits = input.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("251")) digits = digits.slice(3);
  else if (digits.startsWith("0")) digits = digits.slice(1);

  // M-Pesa uses Safaricom numbers (07…), Telebirr and CBE Birr use Ethio
  // Telecom numbers (09…). The normalized form is what the payment API wants.
  const prefix = gateway === "mpesa" ? "7" : "9";
  if (!/^\d{9}$/.test(digits) || !digits.startsWith(prefix)) return null;
  return `251${digits}`;
}

function phoneHint(gateway: Gateway) {
  return gateway === "mpesa"
    ? "an M-Pesa number starting with <code>07</code> or <code>+2517</code>"
    : `a ${gatewayLabel(gateway)} number starting with <code>09</code> or <code>+2519</code>`;
}

function phoneExample(gateway: Gateway) {
  return gateway === "mpesa" ? "0712345678" : "0912345678";
}

/** Copy for the ForceReply prompt, shared by the buttons and widget flows. */
function phonePromptText(gateway: Gateway, amount: number) {
  return (
    `You chose <b>${gatewayLabel(gateway)}</b> for <b>${formatEtb(amount)}</b>.\n\n` +
    `Reply with ${phoneHint(gateway)} so the payment request can be sent, e.g. <code>${phoneExample(gateway)}</code>.\n\n` +
    `<i>Your number is used to start this payment and is saved with the donation record.</i>`
  );
}

function phonePlaceholder(gateway: Gateway) {
  return gateway === "mpesa" ? "07xx xxx xxx" : "09xx xxx xxx";
}

function forceReply(placeholder: string) {
  return {
    force_reply: true,
    input_field_placeholder: placeholder,
  };
}

/**
 * Send (or replace) the phone prompt as a ForceReply. The message id is stored
 * with the pending checkout so the prompt can be removed once it is used. On
 * the first prompt, saved numbers for the chosen rail are offered above it.
 */
async function promptForPhone(
  env: Env,
  chatId: number,
  userId: number,
  pending: PendingCheckout,
  text: string,
  withSuggestions = false,
): Promise<void> {
  if (pending.promptMessageId) {
    await deleteMessage(env, chatId, pending.promptMessageId);
  }
  let suggestionMessageId = pending.suggestionMessageId;
  if (withSuggestions && !suggestionMessageId) {
    suggestionMessageId = await sendPhoneSuggestions(
      env,
      chatId,
      userId,
      pending.gateway,
    );
  }
  const messageId = await sendMessageGetId(
    env,
    chatId,
    text,
    forceReply(phonePlaceholder(pending.gateway)),
  );
  const updated: PendingCheckout = { ...pending, promptMessageId: messageId };
  if (suggestionMessageId) updated.suggestionMessageId = suggestionMessageId;
  await env.SESSIONS.put(pendingKey(userId), JSON.stringify(updated), {
    expirationTtl: PENDING_TTL_SECONDS,
  });
}

/**
 * Offer the user's own saved numbers for the selected rail in a rich message
 * with phone-number text and callback buttons. Falls back to a plain message
 * with an inline keyboard when the API rejects rich messages.
 */
async function sendPhoneSuggestions(
  env: Env,
  chatId: number,
  userId: number,
  gateway: Gateway,
): Promise<number | undefined> {
  const suggestions = await getSuggestedPhones(env, userId, gateway);
  if (!suggestions.length) return undefined;

  try {
    return await sendRichMessage(
      env,
      chatId,
      renderPhoneSuggestionsHtml(suggestions, gateway),
    );
  } catch (error) {
    console.warn(
      "Rich phone suggestions rejected, using inline keyboard",
      errorMessage(error),
    );
  }

  try {
    const rows: InlineButton[][] = suggestions.map(({ phone }) => [
      {
        text: `Use ${formatPhone(phone)}`,
        callback_data: `phone:use:${phone}`,
        style: "success",
      },
      {
        text: "Don’t suggest",
        callback_data: `phone:hide:${phone}`,
        style: "primary",
      },
    ]);
    return await sendMessageGetId(
      env,
      chatId,
      `<b>Saved numbers</b>\nPick one for this <b>${escapeHtml(gatewayLabel(gateway))}</b> donation, or reply with a different number. /phones manages saved numbers.`,
      { inline_keyboard: rows },
    );
  } catch (error) {
    console.warn("Could not send phone suggestions", errorMessage(error));
    return undefined;
  }
}

function renderPhoneSuggestionsHtml(
  suggestions: SuggestedPhone[],
  gateway: string,
): string {
  const phones = suggestions
    .map(
      ({ phone }) =>
        `<a href="tel:+${phone}">${escapeHtml(formatPhone(phone))}</a>`,
    )
    .join(" · ");
  const buttons = suggestions
    .map(({ phone }) => {
      const label = escapeHtml(formatPhone(phone));
      return (
        `<tg-button-row>\n` +
        `  <tg-button type="callback_data" style="success" data="phone:use:${phone}">Use ${label}</tg-button>\n` +
        `  <tg-button type="callback_data" style="link" data="phone:hide:${phone}">Don’t suggest</tg-button>\n` +
        `</tg-button-row>`
      );
    })
    .join("\n");
  return (
    `<p><b>Saved numbers</b></p>\n` +
    `<p>${phones}</p>\n` +
    `<p>Pick one below for this <b>${escapeHtml(gatewayLabel(gateway))}</b> donation, or reply with a different number. /cancel to stop, or use /phones to show or hide saved numbers.</p>\n` +
    buttons
  );
}

/** Show the saved-number list, optionally editing the message that toggled it. */
async function showPhones(
  env: Env,
  chatId: number,
  userId: number,
  editMessageId?: number,
): Promise<void> {
  const phones = await getUserPhones(env, userId);
  const { text, replyMarkup } = renderPhonesView(phones);
  if (editMessageId) {
    return editMessageText(
      env,
      chatId,
      editMessageId,
      text,
      replyMarkup ?? { inline_keyboard: [] },
    );
  }
  return sendMessage(env, chatId, text, replyMarkup);
}

function renderPhonesView(phones: SavedPhone[]): {
  text: string;
  replyMarkup?: { inline_keyboard: InlineButton[][] };
} {
  if (!phones.length) {
    return {
      text: "You don’t have any saved phone numbers yet. Once you start a donation with a number, it can be suggested next time. Send /donate to start.",
    };
  }
  const lines = phones.map(
    (saved) =>
      `• ${escapeHtml(formatPhone(saved.phone))} — ${saved.hiddenAt ? "hidden" : "suggested"}`,
  );
  const rows: InlineButton[][] = phones.map((saved) => [
    {
      text: `${saved.hiddenAt ? "Show" : "Hide"} ${formatPhone(saved.phone)}`,
      callback_data: `phone:toggle:${saved.phone}`,
      style: saved.hiddenAt ? "success" : "primary",
    },
  ]);
  return {
    text:
      `<b>Saved numbers</b>\n\n` +
      `These are the numbers you’ve used to start a donation. Hidden numbers stay saved but won’t be suggested.\n\n` +
      `${lines.join("\n")}\n\n` +
      `Tap a button to hide or show that number in suggestions.`,
    replyMarkup: { inline_keyboard: rows },
  };
}

function removeKeyboard() {
  return { remove_keyboard: true };
}

async function showStatus(
  chatId: number,
  userId: number | undefined,
  env: Env,
) {
  if (!userId) {
    return sendMessage(
      env,
      chatId,
      "I couldn’t identify this Telegram account. Start a new checkout with /donate.",
    );
  }
  const raw = await env.SESSIONS.get(sessionKey(userId));
  if (!raw) {
    return sendMessage(
      env,
      chatId,
      "You don’t have a recent checkout to check. Send /donate to start one.",
    );
  }

  let session: Session;
  try {
    session = JSON.parse(raw) as Session;
  } catch {
    return sendMessage(
      env,
      chatId,
      "I couldn’t read your last checkout. Send /donate to start a new one.",
    );
  }
  if (Date.now() - session.createdAt > 86400000) {
    return sendMessage(
      env,
      chatId,
      "That checkout has expired. Send /donate to start a new one.",
    );
  }

  const payment = paymentClient(env);
  const status = await payment.getCheckoutStatus(session.sessionId);
  if (status.status === "completed") {
    const message = `✅ Payment received — thank you for donating ${formatEtb(session.amountMinor / 100)}!`;
    let gateway: string | null = null;
    try {
      const existing = await getDonationBySession(env, session.sessionId);
      if (existing) {
        gateway = existing.gateway ?? null;
        const changed = await markDonationCompleted(
          env,
          session.sessionId,
          status.orderId,
        );
        if (changed) {
          await deleteCheckoutMessage(env, userId, session.sessionId);
        }
      } else {
        // The row can be missing if this session was created before D1 was
        // available; backfill it so the donor appears in the hall of fame.
        await upsertDonation(env, {
          userId,
          sessionId: session.sessionId,
          amountMinor: session.amountMinor,
          gateway: "unknown",
          status: "completed",
          orderId: status.orderId,
          completedAt: Date.now(),
          phone: session.phone ?? null,
        });
        await deleteCheckoutMessage(env, userId, session.sessionId);
      }
    } catch (error) {
      console.error("Could not record completed donation", errorMessage(error));
    }
    await sendCelebration(
      env,
      chatId,
      {
        amount: session.amountMinor / 100,
        gateway,
        reference: status.orderId,
      },
      message,
    );
  } else if (status.status === "expired") {
    try {
      const changed = await markDonationExpired(env, session.sessionId);
      if (changed) {
        await deleteCheckoutMessage(env, userId, session.sessionId);
      }
    } catch (error) {
      console.error("Could not record expired donation", errorMessage(error));
    }
    const reason = status.failure?.message
      ? ` (${escapeHtml(status.failure.message)})`
      : "";
    await sendFailure(
      env,
      chatId,
      {
        reason: "That checkout expired.",
        detail: status.failure?.message ?? null,
        amount: session.amountMinor / 100,
        variant: "expired",
      },
      `That checkout expired${reason}. Send /donate to create a new one.`,
      tryAgainKeyboard(),
    );
  } else {
    await sendMessage(
      env,
      chatId,
      `Your ${formatEtb(session.amountMinor / 100)} checkout is still ${status.status}. Finish payment, then check again with /status.`,
    );
  }
}

function isHallOfFameCommand(command: string | undefined) {
  return (
    command === "halloffame" || command === "top" || command === "topdonors"
  );
}

/** First word of a `/start` deep link payload, lowercased. */
function startPayload(messageText: string): string | undefined {
  const payload = messageText.trim().split(/\s+/)[1];
  return payload ? payload.toLowerCase() : undefined;
}

async function showHallOfFame(chatId: number, env: Env) {
  try {
    await sendHallOfFame(env, chatId);
  } catch (error) {
    console.error("Could not load hall of fame", errorMessage(error));
    await sendMessage(
      env,
      chatId,
      "I couldn’t load the hall of fame right now. Try again in a moment.",
    );
  }
}

/** Telegram Stars amount picker, independent of the ETB widget flow. */
async function showStarsAmounts(
  env: Env,
  chatId: number,
  editMessageId?: number,
): Promise<void> {
  const amounts = parseStarAmounts(env.STAR_AMOUNTS);
  const rows: InlineButton[][] = [];
  for (let index = 0; index < amounts.length; index += 2) {
    rows.push(
      amounts.slice(index, index + 2).map((amount) => ({
        text: `${amount} ⭐`,
        callback_data: `stars:${amount}`,
        style: "primary" as const,
      })),
    );
  }
  rows.push([{ text: "Cancel", callback_data: "cancel", style: "danger" }]);
  const text =
    `⭐ <b>Donate with Telegram Stars</b>\n\n` +
    `Telegram Stars are Telegram’s in-app currency. Choose an amount:`;
  if (editMessageId) {
    return editMessageText(env, chatId, editMessageId, text, {
      inline_keyboard: rows,
    });
  }
  return sendMessage(env, chatId, text, { inline_keyboard: rows });
}

function starsPayload(userId: number, amount: number): string {
  const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  return `stars:${userId}:${amount}:${nonce}`;
}

function parseStarsPayload(
  payload: string,
): { userId: number; amount: number } | null {
  const match = /^stars:(\d+):(\d{1,6}):[a-z0-9]{4,32}$/i.exec(payload);
  if (!match) return null;
  const userId = Number(match[1]);
  const amount = Number(match[2]);
  if (
    !Number.isSafeInteger(userId) ||
    userId <= 0 ||
    !Number.isInteger(amount) ||
    amount <= 0
  ) {
    return null;
  }
  return { userId, amount };
}

async function startStarsInvoice(
  env: Env,
  chatId: number,
  userId: number,
  amount: number,
  messageId?: number,
): Promise<void> {
  if (!parseStarAmounts(env.STAR_AMOUNTS).includes(amount)) {
    return sendMessage(
      env,
      chatId,
      "That Stars amount isn’t available. Send /stars to pick another.",
    );
  }

  const payload = starsPayload(userId, amount);
  await upsertDonation(env, {
    userId,
    sessionId: payload,
    amountMinor: amount,
    currency: "XTR",
    gateway: "stars",
    status: "pending",
  });

  let invoiceId: number | undefined;
  try {
    invoiceId = await sendInvoice(env, {
      chat_id: chatId,
      title: "Donate with Telegram Stars",
      description: `Support this bot with ${amount} Telegram Stars. Thank you!`,
      payload,
      provider_token: "",
      currency: "XTR",
      prices: [{ label: `${amount} Stars`, amount }],
      // Non-empty so forwarded copies link back instead of exposing Pay.
      start_parameter: `stars-${userId}`,
    });
  } catch (error) {
    console.error(
      "Could not send Stars invoice",
      JSON.stringify({ userId, amount, error: errorMessage(error) }),
    );
  }

  if (!invoiceId) {
    await markDonationExpired(env, payload);
    return sendMessage(
      env,
      chatId,
      "I couldn’t open a Stars invoice right now. Please try again in a moment.",
    );
  }
  if (messageId) await deleteMessage(env, chatId, messageId);
}

async function onPreCheckoutQuery(query: TgPreCheckoutQuery, env: Env) {
  const parsed = parseStarsPayload(query.invoice_payload);
  const valid =
    query.currency === "XTR" &&
    parsed !== null &&
    parsed.userId === query.from.id &&
    parsed.amount === query.total_amount;
  if (!valid) {
    console.warn(
      "Rejected Stars pre-checkout",
      JSON.stringify({
        userId: query.from.id,
        currency: query.currency,
        total: query.total_amount,
      }),
    );
    return answerPreCheckoutQuery(
      env,
      query.id,
      false,
      "This Stars invoice is no longer valid. Send /stars to try again.",
    );
  }
  return answerPreCheckoutQuery(env, query.id, true);
}

async function handleStarsPayment(message: TgMessage, env: Env) {
  const payment = message.successful_payment!;
  const userId = message.from?.id;
  if (
    !userId ||
    payment.currency !== "XTR" ||
    !Number.isInteger(payment.total_amount) ||
    payment.total_amount <= 0
  ) {
    console.warn(
      "Ignoring unexpected successful_payment",
      JSON.stringify({
        currency: payment.currency,
        amount: payment.total_amount,
        hasUser: Boolean(userId),
      }),
    );
    return;
  }

  const parsed = parseStarsPayload(payment.invoice_payload);
  const sessionId =
    parsed && parsed.userId === userId
      ? payment.invoice_payload
      : `stars:${userId}:${payment.telegram_payment_charge_id}`;
  try {
    await upsertDonation(
      env,
      {
        userId,
        sessionId,
        amountMinor: payment.total_amount,
        currency: "XTR",
        gateway: "stars",
        status: "completed",
        orderId: payment.telegram_payment_charge_id,
        completedAt: Date.now(),
      },
      true,
    );
  } catch (error) {
    console.error(
      "Could not record Stars donation",
      JSON.stringify({ userId, error: errorMessage(error) }),
    );
  }

  const name = message.from?.first_name
    ? `, ${escapeHtml(message.from.first_name)}`
    : "";
  await sendMessage(
    env,
    message.chat.id,
    `⭐ <b>Thank you${name}!</b>\n\nYour donation of <b>${payment.total_amount} Stars</b> was received.`,
  );
}
