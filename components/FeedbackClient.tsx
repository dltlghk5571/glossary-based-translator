"use client";

import { useCallback, useEffect, useState } from "react";
import { errorText, listFeedback, sendFeedback, type FeedbackEntry } from "@/lib/api";

export default function FeedbackClient({ showList }: { showList: boolean }) {
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [items, setItems] = useState<FeedbackEntry[]>([]);

  const load = useCallback(async () => {
    if (!showList) return;
    try {
      setItems((await listFeedback()).feedback);
    } catch (err) {
      setError(errorText(err));
    }
  }, [showList]);

  useEffect(() => {
    load();
  }, [load]);

  async function submit() {
    setSending(true);
    setError("");
    setSent(false);
    try {
      await sendFeedback(message);
      setMessage("");
      setSent(true);
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <main className="container">
      <h1>Feedback</h1>
      <section className="card">
        <p className="hint">번역기 사용 중 불편한 점이나 개선 의견을 남겨 주세요. 급한 문의: kaistglobalization@gmail.com</p>
        <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={6} maxLength={2000} style={{ width: "100%" }} />
        <button className="button" onClick={submit} disabled={sending || !message.trim()}>
          보내기
        </button>
        {sent && <p className="hint">보냈습니다. 감사합니다.</p>}
        {error && <p className="error-text">{error}</p>}
      </section>
      {showList && (
        <section className="card" style={{ marginTop: 16 }}>
          <h2>받은 피드백</h2>
          {items.length === 0 && <p className="hint">아직 받은 피드백이 없습니다.</p>}
          {items.map((f) => (
            <div key={f.id} style={{ borderTop: "1px solid #ddd", padding: "8px 0" }}>
              <div className="hint">
                {f.username} · {new Date(f.createdAt).toLocaleString("ko-KR")}
              </div>
              <div style={{ whiteSpace: "pre-wrap" }}>{f.message}</div>
            </div>
          ))}
        </section>
      )}
    </main>
  );
}
