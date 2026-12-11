import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AREA_LIST, DEFAULT_POINTS, type AreaId, type CollectionPoint } from './schedule';
import { bahiaNow, fmtCountdown, pad2, timeToMinutes, type BahiaNow } from './bahiaTime';

type Speed = 'lento' | 'medio' | 'rapido';
type FontSize = 'compacto' | 'normal' | 'grande';
type Scope = 'momento' | 'turno';

interface Settings {
  areas: AreaId[]; // vazio = todas
  speed: Speed;
  fontSize: FontSize;
  scope: Scope;
  preAlertMinutes: number;
  muted: boolean;
  paused: boolean;
  showList: boolean;
}

const DEFAULTS: Settings = {
  areas: [],
  speed: 'medio',
  fontSize: 'normal',
  scope: 'momento',
  preAlertMinutes: 10,
  muted: false,
  paused: false,
  showList: false,
};

const SETTINGS_KEY = 'ura_letreiro_settings_v1';
// Marca a migração única para o modo faixa (lista de baixo recolhida por padrão).
const SLIM_MIGRATION_KEY = 'ura_letreiro_slim_v2';
const CONFIRMED_KEY = 'ura_letreiro_confirmed_v1';
const ALERT_WINDOW_MIN = 5; // "hora da coleta" fica ativa por 5 min ou até confirmar
const SPEED_PX: Record<Speed, number> = { lento: 45, medio: 80, rapido: 130 };

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const migrated = localStorage.getItem(SLIM_MIGRATION_KEY) === '1';
    if (!migrated) localStorage.setItem(SLIM_MIGRATION_KEY, '1');
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    const merged = { ...DEFAULTS, ...parsed, areas: Array.isArray(parsed.areas) ? parsed.areas : [] };
    // Antes a lista vinha aberta por padrão; recolhe uma vez. Depois disso vale a escolha do usuário.
    if (!migrated) merged.showList = false;
    return merged;
  } catch {
    return DEFAULTS;
  }
}

function loadConfirmed(): Record<string, string> {
  try {
    const raw = localStorage.getItem(CONFIRMED_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

interface SlotItem {
  point: CollectionPoint;
  time: string;
}

interface Slot {
  key: string; // YYYY-MM-DD-HH:MM
  dateKey: string;
  time: string;
  wall: number; // início do slot (relógio de parede em ms UTC)
  items: SlotItem[];
}

const DAY = 24 * 60 * 60 * 1000;

/** Monta todos os horários (slots) de ontem até depois de amanhã, já filtrados por área. */
function buildSlots(now: BahiaNow, areas: AreaId[]): Slot[] {
  const map = new Map<string, Slot>();
  const todayMid = Date.UTC(now.y, now.mo - 1, now.d);
  for (let off = -1; off <= 2; off++) {
    const dayStart = todayMid + off * DAY;
    const dt = new Date(dayStart);
    const wd = dt.getUTCDay();
    const dateKey = dt.getUTCFullYear() + '-' + pad2(dt.getUTCMonth() + 1) + '-' + pad2(dt.getUTCDate());
    for (const point of DEFAULT_POINTS) {
      if (!point.enabled || point.isFreeTime) continue;
      if (areas.length && !areas.includes(point.area)) continue;
      if (point.weekdays && !point.weekdays.includes(wd)) continue;
      for (const time of point.times) {
        const key = dateKey + '-' + time;
        let slot = map.get(key);
        if (!slot) {
          slot = { key, dateKey, time, wall: dayStart + timeToMinutes(time) * 60000, items: [] };
          map.set(key, slot);
        }
        slot.items.push({ point, time });
      }
    }
  }
  return [...map.values()].sort((a, b) => a.wall - b.wall);
}

type Phase = 'normal' | 'pre' | 'now';

interface Active {
  phase: Phase;
  slot: Slot | null;
  /** slot exibido no letreiro (o atual ou o próximo) */
  msToSlot: number;
}

function computeActive(now: BahiaNow, slots: Slot[], confirmed: Record<string, string>, preMin: number): Active {
  // slot em andamento (dentro da janela de alerta e não confirmado)
  const running = slots.find(
    (s) => now.wall >= s.wall && now.wall < s.wall + ALERT_WINDOW_MIN * 60000 && !confirmed[s.key]
  );
  if (running) return { phase: 'now', slot: running, msToSlot: now.wall - running.wall };
  const next = slots.find((s) => s.wall > now.wall) ?? null;
  if (!next) return { phase: 'normal', slot: null, msToSlot: 0 };
  const ms = next.wall - now.wall;
  return { phase: ms <= preMin * 60000 ? 'pre' : 'normal', slot: next, msToSlot: ms };
}

function shiftRange(h: number): { start: number; end: number; label: string } {
  if (h < 8) return { start: 0, end: 8, label: '00h–08h' };
  if (h < 16) return { start: 8, end: 16, label: '08h–16h' };
  return { start: 16, end: 24, label: '16h–00h' };
}

/* ---------------- som ---------------- */
let audioCtx: AudioContext | null = null;
let audioUnlocked = false;
function unlockAudio() {
  audioUnlocked = true;
  getCtx();
}
function getCtx(): AudioContext | null {
  // navegadores só liberam áudio depois de um gesto do usuário
  if (!audioUnlocked) return null;
  try {
    if (!audioCtx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      audioCtx = new Ctor();
    }
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}

function beep(kind: 'pre' | 'now') {
  const ctx = getCtx();
  if (!ctx) return;
  const count = kind === 'now' ? 3 : 1;
  const freq = kind === 'now' ? 880 : 660;
  for (let i = 0; i < count; i++) {
    const t0 = ctx.currentTime + i * 0.28;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(kind === 'now' ? 0.18 : 0.1, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + 0.22);
  }
}

/* ---------------- instalação PWA ---------------- */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function TickerItem({ item, shiftMode }: { item: SlotItem; shiftMode: boolean }) {
  const p = item.point;
  return (
    <span className="tk-item">
      <span className="tk-area">{p.area}</span>
      <span className="tk-code">{p.code}</span>
      <span className="tk-old">{p.oldCode}</span>
      <span className="tk-mat">{p.material}</span>
      <span className="tk-time" title={shiftMode ? 'Horário da coleta' : undefined}>
        {item.time}
      </span>
      <span className="tk-sep" aria-hidden="true">◆</span>
    </span>
  );
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [confirmed, setConfirmed] = useState<Record<string, string>>(loadConfirmed);
  const [now, setNow] = useState<BahiaNow>(() => bahiaNow());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [demo, setDemo] = useState(false);
  const [installEvt, setInstallEvt] = useState<BeforeInstallPromptEvent | null>(null);
  const [standalone, setStandalone] = useState(
    () => window.matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
  );

  // relógio: atualiza a cada 250 ms alinhado
  useEffect(() => {
    const id = window.setInterval(() => setNow(bahiaNow()), 250);
    const onVis = () => setNow(bahiaNow());
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [settings]);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallEvt(null);
      setStandalone(true);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  // desbloqueia o áudio no primeiro toque/clique
  useEffect(() => {
    const unlock = () => {
      unlockAudio();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const update = (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch }));

  const slots = useMemo(() => buildSlots(now, settings.areas), [now.dateKey, now.wd, settings.areas]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = useMemo(
    () => computeActive(now, slots, confirmed, settings.preAlertMinutes),
    [now, slots, confirmed, settings.preAlertMinutes]
  );

  const phase: Phase = demo ? 'now' : active.phase;
  const slot = active.slot;

  // bipe quando entra na hora da coleta (uma vez por slot)
  const beepedRef = useRef<string | null>(null);
  useEffect(() => {
    if (active.phase === 'now' && slot && beepedRef.current !== slot.key) {
      beepedRef.current = slot.key;
      if (!settings.muted) beep('now');
    }
    if (active.phase === 'pre' && slot && beepedRef.current !== 'pre-' + slot.key) {
      beepedRef.current = 'pre-' + slot.key;
      if (!settings.muted) beep('pre');
    }
  }, [active.phase, slot, settings.muted]);

  const confirm = useCallback(() => {
    if (demo) {
      setDemo(false);
      return;
    }
    if (!slot) return;
    setConfirmed((c) => {
      const next = { ...c };
      next[slot.key] = pad2(now.h) + ':' + pad2(now.mi);
      // mantém só os últimos 3 dias
      const cutoff = now.wall - 3 * DAY;
      for (const k of Object.keys(next)) {
        const [y, m, d] = k.split('-').map(Number);
        if (Date.UTC(y, m - 1, d) < cutoff - DAY) delete next[k];
      }
      try {
        localStorage.setItem(CONFIRMED_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, [demo, slot, now]);

  const testAlert = () => {
    setDemo(true);
    if (!settings.muted) beep('now');
    window.setTimeout(() => setDemo(false), 8000);
  };

  const install = async () => {
    if (!installEvt) return;
    await installEvt.prompt();
    await installEvt.userChoice;
    setInstallEvt(null);
  };

  // itens do letreiro
  const shift = shiftRange(now.h);
  const shiftItems = useMemo<SlotItem[]>(() => {
    if (settings.scope !== 'turno') return [];
    return slots
      .filter((s) => s.dateKey === now.dateKey)
      .filter((s) => {
        const m = timeToMinutes(s.time);
        return m >= shift.start * 60 && m < shift.end * 60;
      })
      .flatMap((s) => s.items);
  }, [settings.scope, slots, now.dateKey, shift.start, shift.end]);

  const slotItems = slot ? slot.items : [];
  const tickerItems = settings.scope === 'turno' ? shiftItems : slotItems;
  const shiftMode = settings.scope === 'turno';

  // repete a sequência para que cada metade da trilha cubra a largura visível
  const viewportRef = useRef<HTMLDivElement>(null);
  const halfRef = useRef<HTMLDivElement>(null);
  const [repeat, setRepeat] = useState(2);
  const [duration, setDuration] = useState(30);

  useLayoutEffect(() => {
    const vp = viewportRef.current;
    const half = halfRef.current;
    if (!vp || !half) return;
    const measure = () => {
      const halfW = half.scrollWidth;
      const oneSeq = halfW / repeat;
      if (oneSeq > 0 && halfW < vp.clientWidth + oneSeq * 0.05 && repeat < 40) {
        setRepeat((r) => r + 1);
        return;
      }
      if (oneSeq > 0 && repeat > 1 && halfW - oneSeq >= vp.clientWidth + oneSeq * 0.05) {
        setRepeat((r) => Math.max(1, r - 1));
        return;
      }
      setDuration(Math.max(6, halfW / SPEED_PX[settings.speed]));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(vp);
    ro.observe(half);
    return () => ro.disconnect();
  }, [repeat, tickerItems.length, settings.speed, settings.fontSize, settings.scope, slot?.key]);

  const clock = pad2(now.h) + ':' + pad2(now.mi) + ':' + pad2(now.s);
  const slotTime = slot ? slot.time : '--:--';
  const areasOfSlot = slot ? [...new Set(slot.items.map((i) => i.point.area))] : [];

  let statusText: string;
  if (phase === 'now') statusText = '● COLETA AGORA ' + slotTime;
  else if (phase === 'pre') statusText = '▲ CHEGANDO ' + slotTime + ' · em ' + fmtCountdown(active.msToSlot);
  else statusText = 'PRÓXIMA ' + slotTime + ' · em ' + fmtCountdown(active.msToSlot);

  let shortStatus: string;
  if (phase === 'now') shortStatus = '● AGORA ' + slotTime;
  else if (phase === 'pre') shortStatus = '▲ ' + slotTime + ' · ' + fmtCountdown(active.msToSlot);
  else shortStatus = 'PRÓX ' + slotTime + ' · ' + fmtCountdown(active.msToSlot);

  const listTitle = shiftMode
    ? 'Turno atual ' + shift.label
    : phase === 'now'
      ? 'Coleta das ' + slotTime
      : phase === 'pre'
        ? 'Coleta chegando · ' + slotTime
        : 'Próxima coleta · ' + slotTime;

  const renderHalf = (hidden: boolean) => (
    <div className="tk-half" ref={hidden ? undefined : halfRef} aria-hidden={hidden || undefined}>
      {tickerItems.length === 0 ? (
        <span className="tk-item">
          <span className="tk-mat">Nenhum ponto programado</span>
          <span className="tk-sep" aria-hidden="true">◆</span>
        </span>
      ) : (
        Array.from({ length: repeat }).map((_, r) => (
          <span className="tk-seq" key={r}>
            {shiftMode && (
              <span className="tk-item tk-head">
                <span className="tk-code">TURNO {shift.label}</span>
                <span className="tk-sep" aria-hidden="true">◆</span>
              </span>
            )}
            {!shiftMode && r === 0 && null}
            {tickerItems.map((it, i) => (
              <TickerItem key={r + '-' + i + '-' + it.point.id + '-' + it.time} item={it} shiftMode={shiftMode} />
            ))}
          </span>
        ))
      )}
    </div>
  );

  const toggleArea = (a: AreaId) => {
    const has = settings.areas.includes(a);
    update({ areas: has ? settings.areas.filter((x) => x !== a) : [...settings.areas, a] });
  };

  return (
    <div className={'app phase-' + phase + ' fs-' + settings.fontSize + (settings.showList ? '' : ' list-hidden')}>
      <div className="strip">
        <div className="pin">
          <div className="pin-top">
            <span className="clock" aria-label="Hora da Bahia">{clock}</span>
          </div>
          <div className="pin-status">
            <span className="status">
              <span className="st-full">{statusText}</span>
              <span className="st-short">{shortStatus}</span>
            </span>
            {phase === 'now' && (
              <button className="btn confirm" onClick={confirm}>
                Confirmar
              </button>
            )}
          </div>
        </div>

        <div className="viewport" ref={viewportRef}>
          <div
            className={'track' + (settings.paused ? ' paused' : '')}
            style={{ animationDuration: duration + 's' }}
          >
            {renderHalf(false)}
            {renderHalf(true)}
          </div>
        </div>

        <div className="controls">
          <button
            className="btn icon"
            onClick={() => update({ paused: !settings.paused })}
            title={settings.paused ? 'Continuar letreiro' : 'Pausar letreiro'}
            aria-label={settings.paused ? 'Continuar letreiro' : 'Pausar letreiro'}
          >
            {settings.paused ? '▶' : '❚❚'}
          </button>
          <button
            className="btn icon"
            onClick={() => update({ muted: !settings.muted })}
            title={settings.muted ? 'Ativar som' : 'Silenciar'}
            aria-label={settings.muted ? 'Ativar som' : 'Silenciar'}
          >
            {settings.muted ? '🔇' : '🔊'}
          </button>
          <button className="btn icon" onClick={testAlert} title="Testar alerta" aria-label="Testar alerta">
            ⚑
          </button>
          {installEvt && !standalone && (
            <button className="btn icon" onClick={install} title="Instalar aplicativo" aria-label="Instalar aplicativo">
              ⤓
            </button>
          )}
          <button
            className="btn icon"
            onClick={() => update({ showList: !settings.showList })}
            title={settings.showList ? 'Ocultar lista (modo faixa)' : 'Mostrar lista'}
            aria-label={settings.showList ? 'Ocultar lista (modo faixa)' : 'Mostrar lista'}
          >
            {settings.showList ? '▤' : '▭'}
          </button>
          <button
            className={'btn icon' + (settingsOpen ? ' on' : '')}
            onClick={() => setSettingsOpen((o) => !o)}
            title="Configurações"
            aria-label="Configurações"
            aria-expanded={settingsOpen}
          >
            ⚙
          </button>
        </div>
      </div>

      {settingsOpen && (
        <div className="settings" role="dialog" aria-label="Configurações do letreiro">
          <div className="settings-head">
            <strong>Configurações</strong>
            <button className="btn icon" onClick={() => setSettingsOpen(false)} aria-label="Fechar">✕</button>
          </div>

          <div className="group">
            <div className="label">Áreas</div>
            <div className="chips">
              <button className={'chip' + (settings.areas.length === 0 ? ' on' : '')} onClick={() => update({ areas: [] })}>
                Todas
              </button>
              {AREA_LIST.map((a) => (
                <button key={a} className={'chip' + (settings.areas.includes(a) ? ' on' : '')} onClick={() => toggleArea(a)}>
                  {a}
                </button>
              ))}
            </div>
          </div>

          <div className="group">
            <div className="label">Velocidade do letreiro</div>
            <div className="chips">
              {(['lento', 'medio', 'rapido'] as Speed[]).map((v) => (
                <button key={v} className={'chip' + (settings.speed === v ? ' on' : '')} onClick={() => update({ speed: v })}>
                  {v === 'lento' ? 'Lento' : v === 'medio' ? 'Médio' : 'Rápido'}
                </button>
              ))}
            </div>
          </div>

          <div className="group">
            <div className="label">Tamanho da fonte</div>
            <div className="chips">
              {(['compacto', 'normal', 'grande'] as FontSize[]).map((v) => (
                <button key={v} className={'chip' + (settings.fontSize === v ? ' on' : '')} onClick={() => update({ fontSize: v })}>
                  {v === 'compacto' ? 'Compacto' : v === 'normal' ? 'Normal' : 'Grande'}
                </button>
              ))}
            </div>
          </div>

          <div className="group">
            <div className="label">O que mostrar no letreiro</div>
            <div className="chips">
              <button className={'chip' + (settings.scope === 'momento' ? ' on' : '')} onClick={() => update({ scope: 'momento' })}>
                Coleta do momento / próxima
              </button>
              <button className={'chip' + (settings.scope === 'turno' ? ' on' : '')} onClick={() => update({ scope: 'turno' })}>
                Turno atual
              </button>
            </div>
          </div>

          <div className="group">
            <div className="label">Pré-aviso (chegando)</div>
            <div className="chips">
              {[5, 10, 15, 20].map((m) => (
                <button
                  key={m}
                  className={'chip' + (settings.preAlertMinutes === m ? ' on' : '')}
                  onClick={() => update({ preAlertMinutes: m })}
                >
                  {m}m
                </button>
              ))}
            </div>
          </div>

          <div className="group">
            <div className="label">Lista abaixo do letreiro</div>
            <div className="chips">
              <button className={'chip' + (settings.showList ? ' on' : '')} onClick={() => update({ showList: true })}>Mostrar</button>
              <button className={'chip' + (!settings.showList ? ' on' : '')} onClick={() => update({ showList: false })}>Ocultar (modo faixa)</button>
            </div>
          </div>
        </div>
      )}

      {settings.showList && (
        <main className="below">
          <section className="panel">
            <div className="panel-head">
              <h1>{listTitle}</h1>
              <span className="panel-sub">
                {shiftMode
                  ? shiftItems.length + ' coletas no turno'
                  : slotItems.length + ' ponto' + (slotItems.length === 1 ? '' : 's') + (areasOfSlot.length ? ' · ' + areasOfSlot.join(', ') : '')}
                {settings.areas.length ? ' · filtro: ' + settings.areas.join(', ') : ''}
              </span>
              {slot && confirmed[slot.key] && phase !== 'now' && (
                <span className="panel-sub">última confirmada às {confirmed[slot.key]}</span>
              )}
            </div>
            <div className="cards">
              {(shiftMode ? shiftItems : slotItems).map((it, i) => {
                const done = confirmed[now.dateKey + '-' + it.time];
                return (
                  <div className={'card' + (shiftMode && done ? ' done' : '')} key={i + '-' + it.point.id + '-' + it.time}>
                    <div className="card-row">
                      <span className="tk-area">{it.point.area}</span>
                      <span className="card-time">{it.time}</span>
                    </div>
                    <div className="card-code">{it.point.code}</div>
                    <div className="card-old">{it.point.oldCode}</div>
                    <div className="card-mat">{it.point.material}</div>
                    {shiftMode && done && <div className="card-done">✓ confirmada {done}</div>}
                  </div>
                );
              })}
            </div>
          </section>

          {!shiftMode && (
            <section className="panel next-slots">
              <div className="panel-head">
                <h2>Próximos horários</h2>
              </div>
              <div className="slots">
                {slots
                  .filter((s) => s.wall > now.wall && s.key !== slot?.key)
                  .slice(0, 6)
                  .map((s) => (
                    <div className="slot" key={s.key}>
                      <span className="slot-time">
                        {s.time}
                        {s.dateKey !== now.dateKey ? <small> +1d</small> : null}
                      </span>
                      <span className="slot-areas">{[...new Set(s.items.map((i) => i.point.area))].join(' · ')}</span>
                      <span className="slot-count">{s.items.length} pt</span>
                    </div>
                  ))}
              </div>
            </section>
          )}

          <footer className="foot">
            Horário da Bahia (UTC-3) · {pad2(now.d)}/{pad2(now.mo)}/{now.y} · Letreiro de Coletas URA
          </footer>
        </main>
      )}
    </div>
  );
}
