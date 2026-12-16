export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function text(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export function formatEtb(amount: number): string {
  return `${amount.toLocaleString("en-US")} ETB`;
}

export function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ]!,
  );
}

/** Approximate visible character count for Telegram HTML messages. */
export function visibleHtmlLength(html: string): number {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, "x").length;
}

export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "—";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("251")) {
    return `+251 ${digits.slice(3, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
  }
  return phone;
}

/** Normalized phone (251...) must match the selected payment rail. */
export function phoneMatchesGateway(phone: string, gateway: string): boolean {
  if (!/^251\d{9}$/.test(phone)) return false;
  return phone.startsWith(gateway === "mpesa" ? "2517" : "2519");
}

export function gatewayLabel(gateway: string): string {
  return (
    (
      { telebirr: "Telebirr", mpesa: "M-Pesa", cbe: "CBE Birr" } as Record<
        string,
        string
      >
    )[gateway] ?? gateway
  );
}

export function normalizeUrl(value: string): string {
  return value.replace(/\/+$/, "");
}

export async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
