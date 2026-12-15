export type ReceiptCardItem =
  | { kind: "heading"; text: string }
  | { kind: "row"; left: string; right: string };

export type ReceiptCardModel = {
  badge: string;
  accentColor: string;
  title: string;
  subtitle: string;
  sections: ReceiptCardItem[][];
  footerLeft: string;
  footerRight: string;
};

function isSeparatorLine(line: string): boolean {
  return /^[-─━═=_*·•\s]{3,}$/.test(line);
}

function splitKeyValue(line: string): { left: string; right: string } | null {
  const cleaned = line.replace(/^[•·\-*]\s+/, "").trim();
  if (!cleaned) return null;
  const idx = cleaned.indexOf(":");
  if (idx <= 0 || idx >= cleaned.length - 1) return null;
  const left = cleaned.slice(0, idx).trim();
  const right = cleaned.slice(idx + 1).trim();
  if (!left || !right) return null;
  // Avoid splitting bare timestamps like "14:05 น." or URLs "https://..."
  if (/^\d{1,2}$/.test(left) && /^\d{2}/.test(right)) return null;
  if (/^https?$/i.test(left) && right.startsWith("//")) return null;
  return { left, right };
}

export function parseReceiptCard(
  summaryText: string,
  meta: {
    badge?: string;
    accentColor?: string;
    title: string;
    subtitle?: string;
    footerLeft?: string;
    footerRight?: string;
  }
): ReceiptCardModel {
  const rawLines = (summaryText || "").split(/\r?\n/);
  const sections: ReceiptCardItem[][] = [];
  let current: ReceiptCardItem[] = [];

  const flush = () => {
    if (current.length) {
      sections.push(current);
      current = [];
    }
  };

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || isSeparatorLine(trimmed)) {
      flush();
      continue;
    }
    const kv = splitKeyValue(trimmed);
    if (kv) {
      current.push({ kind: "row", left: kv.left, right: kv.right });
    } else {
      const heading = trimmed.replace(/:$/, "").trim();
      if (heading) current.push({ kind: "heading", text: heading });
    }
  }
  flush();

  const color = /^#[0-9a-f]{6}$/i.test((meta.accentColor || "").trim()) ? meta.accentColor!.trim() : "#1DB446";
  return {
    badge: (meta.badge || "REPORT").trim().slice(0, 40) || "REPORT",
    accentColor: color,
    title: (meta.title || "รายงานสรุป").trim().slice(0, 120) || "รายงานสรุป",
    subtitle: (meta.subtitle || "").trim().slice(0, 160),
    sections: sections.slice(0, 12),
    footerLeft: (meta.footerLeft || "อัปเดตเมื่อ").trim().slice(0, 60),
    footerRight: (meta.footerRight || "").trim().slice(0, 60),
  };
}

export function buildLineReceiptFlexBubble(card: ReceiptCardModel, safeUrl = ""): Record<string, unknown> {
  const bodyContents: Record<string, unknown>[] = [
    {
      type: "text",
      text: card.badge || "REPORT",
      weight: "bold",
      color: card.accentColor || "#1DB446",
      size: "sm",
    },
    {
      type: "text",
      text: card.title || "รายงานสรุป",
      weight: "bold",
      size: "xl",
      margin: "md",
      color: "#111827",
      wrap: true,
    },
  ];

  if (card.subtitle) {
    bodyContents.push({
      type: "text",
      text: card.subtitle,
      size: "xs",
      color: "#9ca3af",
      wrap: true,
      margin: "xs",
    });
  }

  for (const section of card.sections) {
    if (!section.length) continue;
    bodyContents.push({ type: "separator", margin: "lg", color: "#e5e7eb" });
    const rows: Record<string, unknown>[] = [];
    for (const item of section.slice(0, 20)) {
      if (item.kind === "heading") {
        rows.push({
          type: "text",
          text: item.text.slice(0, 160),
          size: "xs",
          weight: "bold",
          color: "#64748b",
          wrap: true,
          margin: rows.length ? "sm" : "none",
        });
      } else {
        rows.push({
          type: "box",
          layout: "horizontal",
          spacing: "sm",
          contents: [
            {
              type: "text",
              text: item.left.slice(0, 120),
              size: "sm",
              color: "#555555",
              flex: 3,
              wrap: true,
            },
            {
              type: "text",
              text: item.right.slice(0, 80),
              size: "sm",
              color: "#111111",
              weight: "bold",
              align: "end",
              flex: 2,
              wrap: true,
            },
          ],
        });
      }
    }
    bodyContents.push({
      type: "box",
      layout: "vertical",
      margin: "lg",
      spacing: "sm",
      contents: rows,
    });
  }

  if (card.footerLeft || card.footerRight) {
    bodyContents.push({ type: "separator", margin: "xl", color: "#e5e7eb" });
    bodyContents.push({
      type: "box",
      layout: "horizontal",
      margin: "md",
      contents: [
        {
          type: "text",
          text: card.footerLeft || "อัปเดตเมื่อ",
          size: "xs",
          color: "#9ca3af",
          flex: 0,
        },
        {
          type: "text",
          text: card.footerRight || "—",
          size: "xs",
          color: "#9ca3af",
          align: "end",
        },
      ],
    });
  }

  return {
    type: "bubble",
    size: "mega",
    body: {
      type: "box",
      layout: "vertical",
      paddingAll: "20px",
      contents: bodyContents,
    },
    ...(safeUrl && safeUrl.startsWith("https://")
      ? {
          footer: {
            type: "box",
            layout: "vertical",
            paddingAll: "12px",
            contents: [
              {
                type: "button",
                style: "primary",
                color: card.accentColor || "#1DB446",
                height: "sm",
                action: {
                  type: "uri",
                  label: "เปิดดูรายการ",
                  uri: safeUrl,
                },
              },
            ],
          },
        }
      : {}),
  };
}
