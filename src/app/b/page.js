"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { normalizeBoxCode } from "@/lib/boxes";

export default function OpenBoxPage() {
  const router = useRouter(); const [value, setValue] = useState(""); const [error, setError] = useState("");
  function open(event) { event.preventDefault(); const code = normalizeBoxCode(value); if (!code) { setError("That doesn't look like a box code. Codes are 6 letters and numbers."); return; } router.push(`/b/${code}`); }
  return <main className="box-scan-page"><div className="box-scan-card"><p className="box-kicker">ComixCatalog</p><h1>Open a box</h1><p>Type the six-character code from a longbox label.</p><form onSubmit={open}><input autoCapitalize="characters" inputMode="text" maxLength={8} value={value} onChange={(e) => { setValue(e.target.value); setError(""); }} aria-label="Box code" /><button className="box-button box-button-primary" type="submit">Open</button></form>{error && <p className="box-error" role="alert">{error}</p>}</div></main>;
}
