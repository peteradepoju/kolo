import { Copy, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { copySecret } from "../lib/clipboard";
import { generatePassphrase, generatePassword, strength, STRENGTH_WORDS, WORD_COUNT } from "../lib/crypto";
import { usePrefs } from "../lib/items";
import { Button, PageHeader, Segmented, StrengthBar, Toggle } from "./ui";

// Makes up passwords. Every character comes from the browser's cryptographic random generator,
// and the choice is unbiased (no "mod" skew), so a 20-character password really is 20 characters
// of randomness. Nothing generated here is stored or sent anywhere until you save it on an item.

export function GeneratorView() {
  const { prefs, setPrefs } = usePrefs();
  const [value, setValue] = useState("");
  const mode = prefs.genMode;

  const make = () => setValue(mode === "passphrase"
    ? generatePassphrase(prefs.genWords, "-", prefs.genUpper, prefs.genDigits)
    : generatePassword(prefs.genLength, { upper: prefs.genUpper, digits: prefs.genDigits, symbols: prefs.genSymbols }));

  useEffect(make, [mode, prefs.genLength, prefs.genWords, prefs.genUpper, prefs.genDigits, prefs.genSymbols]);

  const s = strength(value);
  const bits = mode === "passphrase"
    ? Math.round(prefs.genWords * Math.log2(WORD_COUNT) + (prefs.genDigits ? 6.5 : 0))
    : Math.round(prefs.genLength * Math.log2(25 + (prefs.genUpper ? 24 : 0) + (prefs.genDigits ? 8 : 0) + (prefs.genSymbols ? 13 : 0)));

  return (
    <div className="mx-auto w-full max-w-xl px-4 py-5 md:px-6 md:py-8">
      <PageHeader title="Generator" sub="A password worth using is one you never have to remember." />

      <div className="card p-4">
        <div className="min-h-[76px] rounded-xl bg-surface-2 p-3">
          <p className="secret text-[19px] leading-snug">{value}</p>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button variant="primary" className="flex-1" onClick={() => void copySecret(value, "Password copied")}><Copy size={15} /> Copy</Button>
          <Button onClick={make}><RefreshCw size={15} /> Again</Button>
        </div>
        <div className="mt-3 flex items-center gap-3">
          <StrengthBar value={s} label={STRENGTH_WORDS[s]} />
        </div>
        <p className="mt-1.5 text-[11.5px] text-faint">About {bits} bits of randomness — roughly {bits >= 90 ? "beyond anything brute force can reach" : bits >= 70 ? "centuries of guessing" : bits >= 50 ? "years of guessing" : "too little; add length"}.</p>
      </div>

      <div className="card mt-4 divide-y divide-[var(--border)]">
        <div className="flex items-center justify-between p-4">
          <span className="text-[14px]">Style</span>
          <Segmented value={mode} onChange={v => void setPrefs({ genMode: v })}
            options={[{ value: "password" as const, label: "Random" }, { value: "passphrase" as const, label: "Words" }]} />
        </div>
        {mode === "password" ? (
          <label className="flex items-center justify-between gap-4 p-4">
            <span className="text-[14px]">Length <span className="ml-1 tabular text-muted">{prefs.genLength}</span></span>
            <input type="range" min={8} max={64} value={prefs.genLength} onChange={e => void setPrefs({ genLength: Number(e.target.value) })}
              aria-label="Password length" className="w-1/2 accent-[var(--accent)]" />
          </label>
        ) : (
          <label className="flex items-center justify-between gap-4 p-4">
            <span className="text-[14px]">Words <span className="ml-1 tabular text-muted">{prefs.genWords}</span></span>
            <input type="range" min={3} max={10} value={prefs.genWords} onChange={e => void setPrefs({ genWords: Number(e.target.value) })}
              aria-label="Number of words" className="w-1/2 accent-[var(--accent)]" />
          </label>
        )}
        <Row label={mode === "passphrase" ? "Capitalise each word" : "Capital letters"} on={prefs.genUpper} onChange={v => void setPrefs({ genUpper: v })} />
        <Row label={mode === "passphrase" ? "Add a number" : "Numbers"} on={prefs.genDigits} onChange={v => void setPrefs({ genDigits: v })} />
        {mode === "password" && <Row label="Symbols" on={prefs.genSymbols} onChange={v => void setPrefs({ genSymbols: v })} />}
      </div>

      <p className="mt-4 text-center text-[12px] text-faint">
        Look-alike characters (l, I, 1, O, 0) are left out, so a password can be read off a screen and typed somewhere else without a mistake.
      </p>
    </div>
  );
}

function Row({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between p-4">
      <span className="text-[14px]">{label}</span>
      <Toggle on={on} onChange={onChange} label={label} />
    </div>
  );
}
