export type DeliveryState = "smtp_accepted" | "smtp_rejected" | "delivered" | "delayed" | "failed" | "unknown";

export type RecipientDelivery = {
  address: string;
  state: DeliveryState;
  reason?: string;
};

type SmtpResult = {
  accepted?: unknown[];
  rejected?: unknown[];
  rejectedErrors?: Array<{ recipient?: string; responseCode?: number; response?: string; message?: string }>;
};

function normalize(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function recipientDeliveryFromSmtp(recipients: string[], cc: string[], info: SmtpResult): RecipientDelivery[] {
  const accepted = new Set((info.accepted ?? []).map(normalize));
  const rejected = new Set((info.rejected ?? []).map(normalize));
  return [...recipients, ...cc].map((address) => {
    const key = normalize(address);
    if (rejected.has(key)) {
      const error = info.rejectedErrors?.find((entry) => normalize(entry.recipient) === key);
      return { address, state: "smtp_rejected", reason: (error?.response || error?.message || "SMTP отклонил адресата").slice(0, 500) };
    }
    if (accepted.has(key)) return { address, state: "smtp_accepted" };
    return { address, state: "unknown", reason: "SMTP не вернул статус адресата" };
  });
}
