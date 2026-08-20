import { useCallback, useEffect, useRef, useState } from "react";
import { createGame, type GameAPI, type HudState, type ToastMsg } from "./game/engine";
import { initAudio } from "./game/audio";

/* ---------- inline SVG icons (no emoji anywhere) ---------- */
const CoinIcon = ({ className = "w-5 h-5" }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden>
    <circle cx="12" cy="12" r="10" fill="#e8b34b" stroke="#7a4c12" strokeWidth="2" />
    <circle cx="12" cy="12" r="6.5" fill="none" stroke="#7a4c12" strokeWidth="1.4" strokeDasharray="3 2.4" />
    <path d="M12 8.2v7.6M9.4 10c0-1 1.2-1.8 2.6-1.8s2.6.7 2.6 1.7c0 2.4-5.2 1.5-5.2 4 0 1 1.2 1.8 2.6 1.8s2.6-.8 2.6-1.8" fill="none" stroke="#7a4c12" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);
const KegIcon = ({ className = "w-5 h-5" }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden>
    <path d="M7 3h10c1.6 2.6 2.4 5.6 2.4 9S18.6 18.4 17 21H7c-1.6-2.6-2.4-5.6-2.4-9S5.4 5.6 7 3Z" fill="#8a5a2b" stroke="#3a2417" strokeWidth="1.6" />
    <path d="M4.9 8.2h14.2M4.9 15.8h14.2" stroke="#3a2417" strokeWidth="1.8" />
    <circle cx="12" cy="12" r="1.6" fill="#3a2417" />
  </svg>
);
const CannonIcon = ({ className = "w-5 h-5" }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden>
    <path d="M3.2 17.4 15.8 6.6a3.4 3.4 0 0 1 4.8.4l.9-1a1.5 1.5 0 0 1 2.1 2.1l-1 .9a3.4 3.4 0 0 1-.4 4.8L11.4 24.6z" transform="translate(0,-2.4) scale(0.92)" fill="#2e2f35" stroke="#111" strokeWidth="1" />
    <circle cx="7" cy="19.5" r="2.6" fill="#5d3b20" stroke="#2b1608" strokeWidth="1.4" />
    <circle cx="13" cy="19.5" r="2.6" fill="#5d3b20" stroke="#2b1608" strokeWidth="1.4" />
    <path d="M19 3.2l1.8-1.8" stroke="#e8b34b" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
const WheelIcon = ({ className = "w-10 h-10" }: { className?: string }) => (
  <svg viewBox="0 0 100 100" className={className} aria-hidden>
    <g stroke="#e8b34b" strokeWidth="5" strokeLinecap="round" fill="none">
      <circle cx="50" cy="50" r="26" />
      <circle cx="50" cy="50" r="8" fill="#e8b34b" />
      {Array.from({ length: 8 }).map((_, i) => {
        const a = (i * Math.PI) / 4;
        return <line key={i} x1={50 + Math.cos(a) * 8} y1={50 + Math.sin(a) * 8} x2={50 + Math.cos(a) * 42} y2={50 + Math.sin(a) * 42} />;
      })}
    </g>
  </svg>
);
const CompassIcon = ({ deg }: { deg: number }) => (
  <svg viewBox="0 0 60 60" className="w-14 h-14" aria-hidden>
    <circle cx="30" cy="30" r="27" fill="#0a2836" stroke="#e8b34b" strokeWidth="2" />
    {Array.from({ length: 12 }).map((_, i) => {
      const a = (i * Math.PI) / 6;
      return <line key={i} x1={30 + Math.cos(a) * 22} y1={30 + Math.sin(a) * 22} x2={30 + Math.cos(a) * 25.5} y2={30 + Math.sin(a) * 25.5} stroke="#e8b34b" strokeWidth={i % 3 ? 1 : 2} />;
    })}
    <g transform={`rotate(${deg} 30 30)`} className="anim-flicker">
      <path d="M30 10 L34 30 L30 50 L26 30 Z" fill="#d8543e" />
      <path d="M30 10 L34 30 L26 30 Z" fill="#ffd98a" />
    </g>
    <circle cx="30" cy="30" r="3" fill="#0a2836" stroke="#e8b34b" strokeWidth="1.5" />
  </svg>
);
const SkullIcon = ({ className = "w-5 h-5" }: { className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden>
    <path d="M12 2a8 8 0 0 0-8 8c0 2.9 1.5 5 3.5 6.3V20a2 2 0 0 0 2 2h5a2 2 0 0 0 2-2v-3.7C18.5 15 20 12.9 20 10a8 8 0 0 0-8-8Z" fill="#eaf6ef" />
    <circle cx="9" cy="10.5" r="2.2" fill="#062330" />
    <circle cx="15" cy="10.5" r="2.2" fill="#062330" />
    <path d="M12 13.4 10.8 15.6h2.4Z" fill="#062330" />
    <path d="M9.5 19v2.4M12 19v2.6M14.5 19v2.4" stroke="#062330" strokeWidth="1.3" />
  </svg>
);

/* ------------------------------------------------------------------------ */
interface Toast extends ToastMsg {
  id: number;
}

const INITIAL_HUD: HudState = { gold: 0, hits: 0, shots: 0, streak: 0, best: 0, powder: 100, armed: false, inCone: false, sailing: false, windDeg: 0 };

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const apiRef = useRef<GameAPI | null>(null);
  const [hud, setHud] = useState<HudState>(INITIAL_HUD);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [phase, setPhase] = useState<"intro" | "sailing">("intro");
  const idRef = useRef(0);

  const pushToast = useCallback((t: ToastMsg) => {
    const id = ++idRef.current;
    setToasts((ts) => [...ts.slice(-3), { ...t, id }]);
    window.setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), 2700);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const api = createGame(canvas, setHud, pushToast);
    apiRef.current = api;
    return () => api.dispose();
  }, [pushToast]);

  const setSail = () => {
    initAudio();
    apiRef.current?.setSailing(true);
    setPhase("sailing");
  };

  const powderSegs = 12;
  const filled = Math.round((hud.powder / 100) * powderSegs);
  const powderLow = hud.powder < 34;

  return (
    <div className="relative h-full w-full overflow-hidden bg-abyss font-body select-none">
      <canvas ref={canvasRef} className="game-surface absolute inset-0" />
      <div className="vignette pointer-events-none absolute inset-0" />

      {/* ------------------------------ toasts ------------------------------ */}
      <div className="pointer-events-none absolute top-5 left-1/2 z-30 flex w-full max-w-md -translate-x-1/2 flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`anim-toast panel px-4 py-2 text-sm font-bold tracking-wide ${
              t.kind === "gold" ? "text-goldhi" : t.kind === "warn" ? "text-[#ff9b8a]" : "text-foam/90"
            }`}
          >
            {t.msg}
          </div>
        ))}
      </div>

      {/* ------------------------------- HUD -------------------------------- */}
      {phase === "sailing" && (
        <>
          {/* treasure ledger */}
          <div className="anim-rise absolute left-4 top-4 z-20">
            <div className="panel px-4 py-3">
              <div className="flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.28em] text-gold/80">
                <SkullIcon className="h-4 w-4" /> Capt. You · Salt &amp; Powder
              </div>
              <div className="mt-1 flex items-end gap-2">
                <CoinIcon className="mb-1 h-7 w-7" />
                <span className="font-display text-4xl leading-none text-goldhi">{hud.gold}</span>
                <span className="mb-0.5 text-[10px] font-extrabold uppercase tracking-[0.2em] text-foam/50">doubloons</span>
              </div>
              <div className="mt-2 flex gap-4 border-t border-gold/20 pt-2 text-[11px] font-bold text-foam/75">
                <span>
                  Hits <b className="font-display text-base text-foam">{hud.hits}</b>
                </span>
                <span>
                  Shots <b className="font-display text-base text-foam">{hud.shots}</b>
                </span>
                <span>
                  Best streak <b className="font-display text-base text-[#8ce0d2]">×{hud.best}</b>
                </span>
              </div>
              {hud.streak > 1 && (
                <div className="mt-1 text-xs font-extrabold uppercase tracking-widest text-[#ff9d5c]">
                  Streak alive ×{hud.streak}
                </div>
              )}
            </div>
          </div>

          {/* powder + wind */}
          <div className="anim-rise absolute right-4 top-4 z-20" style={{ animationDelay: "0.1s" }}>
            <div className="panel px-4 py-3">
              <div className="flex items-center gap-3">
                <div>
                  <div className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.28em] text-gold/80">
                    <KegIcon className="h-4 w-4" /> Powder
                  </div>
                  <div className="mt-1.5 flex gap-[3px]">
                    {Array.from({ length: powderSegs }).map((_, i) => (
                      <span
                        key={i}
                        className={`h-4 w-2.5 skew-x-[-8deg] border border-black/40 transition-colors duration-200 ${
                          i < filled ? (powderLow ? "bg-[#d8543e]" : "bg-gradient-to-b from-goldhi to-[#b97f24]") : "bg-[#0a2836]"
                        }`}
                      />
                    ))}
                  </div>
                  <div className={`mt-1 text-[10px] font-extrabold uppercase tracking-[0.2em] ${powderLow ? "text-[#ff9b8a]" : "text-foam/50"}`}>
                    {powderLow ? "Damp — reloading" : "Ready to loose"}
                  </div>
                </div>
                <div className="ml-1 flex flex-col items-center border-l border-gold/20 pl-3">
                  <CompassIcon deg={hud.windDeg} />
                  <span className="mt-0.5 text-[9px] font-extrabold uppercase tracking-[0.24em] text-foam/50">Wind</span>
                </div>
              </div>
            </div>
          </div>

          {/* contextual fire hint */}
          <div className="pointer-events-none absolute bottom-6 left-1/2 z-20 -translate-x-1/2">
            <div
              className={`panel flex items-center gap-3 px-5 py-2.5 ${hud.armed && hud.inCone ? "anim-hint" : ""}`}
              style={{
                borderColor: hud.armed
                  ? hud.inCone
                    ? "rgba(232,179,75,0.8)"
                    : "rgba(255,90,60,0.75)"
                  : "rgba(216,84,62,0.55)",
              }}
            >
              <CannonIcon className="h-6 w-6" />
              {hud.armed && hud.inCone ? (
                <span className="font-display text-2xl tracking-wide text-goldhi">
                  Loose! <span className="text-base text-foam/70">— click or</span> <span className="kbd">SPACE</span>
                </span>
              ) : hud.armed ? (
                <span className="text-sm font-extrabold tracking-wide text-[#ff8a6a]">
                  Out of the gun's arc — bear off toward the gold wedge
                </span>
              ) : (
                <span className="text-sm font-bold tracking-wide text-foam/80">
                  Man a cannon — run to the rails, aim with the mouse
                </span>
              )}
            </div>
          </div>

          {/* control guide */}
          <div className="anim-rise absolute bottom-5 left-4 z-20 hidden md:block" style={{ animationDelay: "0.2s" }}>
            <div className="panel px-4 py-3 text-[11px] font-bold text-foam/70">
              <div className="mb-1.5 text-[10px] font-extrabold uppercase tracking-[0.28em] text-gold/80">Ship's orders</div>
              <ul className="space-y-1.5">
                <li><span className="kbd">W A S D</span> scurry about deck</li>
                <li><span className="kbd">SHIFT</span> sprint · <span className="kbd">MOUSE</span> aim</li>
                <li><span className="kbd">CLICK</span> / <span className="kbd">SPACE</span> fire cannon</li>
                <li><span className="kbd">R</span> rally the crew</li>
                <li><span className="kbd">DRAG</span> swing camera · <span className="kbd">WHEEL</span> zoom</li>
              </ul>
            </div>
          </div>

          {/* quarry hint */}
          <div className="anim-rise absolute bottom-5 right-4 z-20 hidden lg:block" style={{ animationDelay: "0.25s" }}>
            <div className="panel px-4 py-3 text-right text-[11px] font-bold text-foam/70">
              <div className="mb-1 text-[10px] font-extrabold uppercase tracking-[0.28em] text-gold/80">Quarry</div>
              Drifting barrels wear <span className="text-[#ff8a70]">red pennants</span>.
              <br />
              Chain hits — streaks pay extra.
            </div>
          </div>
        </>
      )}

      {/* ------------------------------ intro ------------------------------- */}
      {phase === "intro" && (
        <div className="absolute inset-0 z-40 flex items-stretch bg-gradient-to-r from-[#02101a]/88 via-[#02101a]/55 to-[#02101a]/20">
          <div className="flex w-full flex-col justify-center gap-6 px-8 md:flex-row md:items-center md:justify-between md:px-16 lg:px-24">
            {/* left: title block */}
            <div className="max-w-xl">
              <div className="anim-rise flex items-center gap-3 text-[11px] font-extrabold uppercase tracking-[0.4em] text-gold">
                <span className="h-px w-10 bg-gold/70" /> A crewmate simulator on the high seas
              </div>
              <h1 className="anim-rise title-carve font-display mt-3 text-6xl leading-[0.95] md:text-8xl" style={{ animationDelay: "0.08s" }}>
                Salt <span className="text-foam/90">&amp;</span> Powder
              </h1>
              <p className="anim-rise mt-4 max-w-md text-lg font-medium leading-snug text-foam/85" style={{ animationDelay: "0.16s" }}>
                The crew is swabbing, hauling and brawling on a rolling deck. Your job is the loud one —
                man the cannons and smash every <b className="text-goldhi">pennant-barrel</b> bobbing in the swell.
              </p>
              <div className="anim-rise mt-7 flex items-center gap-5" style={{ animationDelay: "0.24s" }}>
                <button onClick={setSail} className="btn-sail rounded-sm px-10 py-3.5 text-3xl">
                  Set Sail
                </button>
                <div className="text-xs font-bold leading-relaxed text-foam/60">
                  sound aboard —
                  <br />
                  cannons are not quiet
                </div>
              </div>
            </div>

            {/* right: orders card + wheel */}
            <div className="anim-rise hidden flex-col items-center gap-6 md:flex" style={{ animationDelay: "0.2s" }}>
              <div className="anim-bob">
                <div className="anim-wheel">
                  <WheelIcon className="h-40 w-40 opacity-90" />
                </div>
              </div>
              <div className="panel w-72 px-5 py-4">
                <div className="mb-2 flex items-center gap-2 text-[10px] font-extrabold uppercase tracking-[0.3em] text-gold">
                  <CannonIcon className="h-4 w-4" /> Gunner's primer
                </div>
                <ul className="space-y-2 text-[12px] font-bold text-foam/80">
                  <li className="flex items-center justify-between gap-2">Scurry <span><span className="kbd">W A S D</span> <span className="kbd">SHIFT</span></span></li>
                  <li className="flex items-center justify-between gap-2">Aim the shot <span className="kbd">MOUSE</span></li>
                  <li className="flex items-center justify-between gap-2">Fire <span><span className="kbd">CLICK</span> <span className="kbd">SPACE</span></span></li>
                  <li className="flex items-center justify-between gap-2">Rally crew <span className="kbd">R</span></li>
                  <li className="flex items-center justify-between gap-2">Swing camera <span className="kbd">DRAG</span></li>
                  <li className="flex items-center justify-between gap-2">Zoom <span className="kbd">WHEEL</span></li>
                </ul>
                <div className="mt-3 border-t border-gold/20 pt-2 text-[11px] font-medium text-foam/55">
                  Each broadside piece trains only <span className="text-gold">±45° off the beam</span> — the gold wedge marks your arc.
                </div>
                <div className="mt-2 border-t border-gold/20 pt-2 text-[11px] font-medium text-foam/55">
                  Step within reach of a rail cannon — it glows gold when it's yours.
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
