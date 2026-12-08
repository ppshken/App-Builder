import Link from "next/link";

export default function NotFound() {
  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        padding: "24px",
        fontFamily: "var(--font-sans, system-ui, sans-serif)",
      }}
    >
      <section
        style={{
          maxWidth: "420px",
          width: "100%",
          padding: "28px",
          borderRadius: "16px",
          border: "1px solid var(--border, #e2e8f0)",
          background: "var(--surface, #ffffff)",
          textAlign: "center",
        }}
      >
        <h1 style={{ fontSize: "22px", margin: "0 0 10px" }}>ไม่พบหน้าที่ต้องการ (404)</h1>
        <p style={{ margin: "0 0 20px", color: "var(--muted, #64748b)", lineHeight: 1.6 }}>
          ลิงก์นี้อาจถูกย้าย ลบออก หรือพิมพ์ที่อยู่ไม่ถูกต้อง
        </p>
        <Link
          href="/"
          style={{
            display: "inline-block",
            padding: "10px 20px",
            borderRadius: "10px",
            background: "var(--accent, #2563eb)",
            color: "#ffffff",
            textDecoration: "none",
            fontWeight: 600,
          }}
        >
          กลับหน้าหลัก
        </Link>
      </section>
    </main>
  );
}
