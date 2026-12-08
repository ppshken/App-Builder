"use client";

export default function AppError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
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
        <h1 style={{ fontSize: "20px", margin: "0 0 10px" }}>เกิดข้อผิดพลาดที่ไม่คาดคิด</h1>
        <p style={{ margin: "0 0 20px", color: "var(--muted, #64748b)", lineHeight: 1.6 }}>
          ระบบไม่สามารถแสดงผลหน้านี้ได้ในขณะนี้ กรุณาลองใหม่อีกครั้ง
        </p>
        <div style={{ display: "flex", gap: "10px", justifyContent: "center" }}>
          <button
            type="button"
            onClick={() => reset()}
            style={{
              padding: "10px 18px",
              borderRadius: "10px",
              border: "none",
              background: "var(--accent, #2563eb)",
              color: "#ffffff",
              cursor: "pointer",
              fontWeight: 600,
            }}
          >
            ลองใหม่
          </button>
          <a
            href="/"
            style={{
              padding: "10px 18px",
              borderRadius: "10px",
              border: "1px solid var(--border, #cbd5e1)",
              color: "inherit",
              textDecoration: "none",
            }}
          >
            กลับหน้าหลัก
          </a>
        </div>
      </section>
    </main>
  );
}
