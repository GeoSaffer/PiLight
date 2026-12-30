// Calibrate Laser… ▸ Scanning offset (gantry lasers; the user, 2026-12-28): engrave a card of striped blocks, a row for
// each speed and a trial offset for each column, click the sharpest block in every row, then a finer card round those.
// The laser's table (Device Settings ▸ Work Area & Motion) is saved from the picks. The card's own logic is in lib/scanOffset.ts.
import { useEffect, useRef, useState } from "react";
import { frameJob, setFlatJobs, startJob, stopLaser } from "../lib/actions";
import { t } from "../lib/i18n";
import { saveMachine } from "../lib/machineSettings";
import { layerFieldsFor, twoTubes } from "../lib/pidev/layerFields";
import { BLOCK_H, BLOCK_W, COLUMNS, FINE, MOST, PITCH_X, PITCH_Y, canGoOn, cardItems, cardSpeeds, firstRows, nextPoint, nextRows, pickedPoints, scanOffsetOf, trial, usualSpeeds, type CardRow } from "../lib/scanOffset";
import { commit, getState, makeLayer, toast, useStore } from "../lib/store";
import type { Item, Layer, Machine, ScanPoint } from "../lib/types";
import { fmtSpeed } from "../lib/units";
import { CalSteps, type CalStep } from "./CalSteps";
import { Num, Segmented, Toggle, useSpeedUnit } from "./fields";

/** Kept while PiLight is open: a card is often burned, taken out and looked at elsewhere. */
let last: { id: string; tube: string; from: number; to: number; power: number; rows: CardRow[]; burned: boolean; picks: (number | undefined)[] } | null = null;

export function ScanOffsetTab({ m, onPage }: { m: Machine; onPage: () => void }) {
  const su = useSpeedUnit("layer.speed");
  const connected = useStore((s) => s.connected && s.machine?.id === m.id);
  const running = useStore((s) => !!s.progress?.running);
  const framing = useStore((s) => !!s.framing);
  const table = scanOffsetOf(m);
  const tubes = twoTubes(m);
  const fresh = (tube: string, from = usualSpeeds(m)[0], to = usualSpeeds(m)[1], power = m.kind === "diode" ? 60 : 25) =>
    ({ id: m.id, tube, from, to, power, rows: firstRows(cardSpeeds(from, to), tube ? table.points2 : table.points), burned: false, picks: [] as (number | undefined)[] });
  const [v, setV] = useState(() => (last?.id === m.id && (!last.tube || tubes) ? last : fresh("")));
  const up = (p: Partial<typeof v>) => setV((o) => (last = { ...o, ...p }));
  const [saved, setSaved] = useState(false);
  const [checked, setChecked] = useState(false);
  const was = v.tube ? table.points2 : table.points;

  useEffect(() => { setFlatJobs(true); return () => setFlatJobs(false); }, []);
  // a frame runs as a job does: only a card's own burn counts
  const burning = useRef<{ what: "card" | "check"; on: boolean } | null>(null);
  useEffect(() => {
    const b = burning.current;
    if (running && b) b.on = true;
    else if (!running && b?.on) {
      burning.current = null;
      if (b.what === "card") up({ burned: true, picks: [] });
      else setChecked(true);
    }
  }, [running]);
  const framingRef = useRef(framing);
  framingRef.current = framing;
  useEffect(() => () => { if (framingRef.current) stopLaser(); }, []);

  const lay = (rows: CardRow[], check = false) => {
    onPage();
    const layers: Layer[] = [], items: Item[] = [];
    cardItems(m, rows, v.power, { source: v.tube || undefined, check }).forEach(({ layer, paths }, i) => {
      const l = makeLayer(i, { ...layer, airAssist: false });
      layers.push(l);
      items.push({ kind: "vector", id: `scan-${i}`, layerId: l.id, name: l.name, paths });
    });
    commit({ layers, items }, { selection: [] });
  };
  // the page shows the card as it is set
  useEffect(() => { if (!getState().progress?.running) lay(v.rows); }, [v.rows, v.power, v.tube]);
  const range = (from: number, to: number) => { setSaved(false); up({ from, to, rows: firstRows(cardSpeeds(from, to), was), burned: false, picks: [] }); };

  const run = async (what: "card" | "check") => {
    lay(v.rows, what === "check");
    if (what === "card") { setSaved(false); up({ burned: false }); }
    burning.current = { what, on: false };
    await startJob();
  };
  const frame = async () => {
    if (framing) return stopLaser();
    burning.current = null;
    await frameJob();
  };
  const goOn = () => { setSaved(false); up({ rows: nextRows(v.rows, v.picks), burned: false, picks: [] }); };
  const save = () => {
    const now = getState().machine!;
    const o = scanOffsetOf(now);
    const points = pickedPoints(v.rows, v.picks, v.tube ? o.points2 : o.points);
    saveMachine({ ...now, scanOffset: { ...o, on: true, ...(v.tube ? { points2: points } : { points }) } });
    setSaved(true);
    setChecked(false);
    toast(t("Scanning offset saved."));
  };

  const power = layerFieldsFor(m).range("power");
  const n = v.picks.filter((p) => p !== undefined).length;
  const more = canGoOn(v.rows, v.picks);
  const atEnd = v.picks.some((p) => p === 0 || p === COLUMNS - 1);
  const finer = v.rows.every((r) => r.step <= FINE);
  const steps: CalStep[] = [
    {
      done: v.burned,
      title: t("Put a flat piece of scrap that shows fine detail (card, plywood) in the middle of the bed and focus. The card has a row for each speed, engraved back and forth"),
      body: (
        <>
          {tubes && <Segmented<string> value={v.tube} onChange={(tube) => { if (!running) { setSaved(false); setV((last = fresh(tube, v.from, v.to, v.power))); } }} options={[["", t("Laser 1")], ["2", t("Laser 2")]]} />}
          <div className="calibrate-settings">
            <Num label={t("Slowest")} unit="mm/s" pick="layer.speed" value={v.from} min={1} step={10} onChange={(x) => range(x, v.to)} />
            <Num label={t("Fastest")} unit="mm/s" pick="layer.speed" value={v.to} min={1} max={Math.max(1, m.maxRate / 60)} step={10} onChange={(x) => range(v.from, x)} />
            <Num label={t("Power")} unit="%" value={v.power} min={Math.max(1, power.min ?? 1)} max={power.max ?? 100} step={1} onChange={(p) => up({ power: p })} />
          </div>
          <div className="row">
            <button className="btn small" disabled={!connected || (running && !framing)} onClick={frame}>{framing ? t("Stop Frame") : t("Frame")}</button>
            {running && !framing
              ? <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>
              : <button className="btn small go" disabled={!connected || running} onClick={() => run("card")}>{finer ? t("Engrave the Finer Card") : t("Engrave the Card")}</button>}
          </div>
        </>
      ),
    },
    {
      done: v.burned && n === v.rows.length,
      title: t("In each row, click the block whose upright bars have the sharpest, straightest edges"),
      body: (
        <>
          <Looks />
          <span className="muted-text">{t("The numbers are engraved above the columns too. Leave a row out if you can't tell.")}</span>
          {n > 0 && more && (
            <>
              <button className="btn small" disabled={running} onClick={goOn}>{atEnd ? t("Go Further") : t("Make a Finer Card")}</button>
              <span className="muted-text">{atEnd ? t("The best block is at the end of a row, so there may be a better one past it. This sets up a card that goes on from there.") : t("Sets up a second card with smaller steps round the blocks you picked. Worth doing for fine work.")}</span>
            </>
          )}
        </>
      ),
    },
    {
      done: saved,
      title: t("Save it to the laser"),
      body: n > 0 && (
        <div className="align-result">
          <table>
            <thead><tr><th>{t("Speed")}</th><th>{t("Line shift")}</th></tr></thead>
            <tbody>{pickedPoints(v.rows, v.picks, was).map((p) => <tr key={p.speed}><td>{fmtSpeed(p.speed, su)}</td><td><b>{p.shift.toFixed(3)} mm</b></td></tr>)}</tbody>
          </table>
          <button className="btn small primary" disabled={saved} onClick={save}>{saved ? t("Saved ✓") : t("Save Scanning Offset")}</button>
        </div>
      ),
    },
    {
      done: checked,
      title: t("Check it: block 1 in each row is without the offset, block 2 with it"),
      body: saved && (running
        ? <button className="btn small" onClick={() => stopLaser()}>{t("Stop")}</button>
        : <button className="btn small go" disabled={!connected} onClick={() => run("check")}>{t("Engrave the Test Pattern")}</button>),
    },
  ];
  return (
    <div className="calibrate-position">
      <div className="calibrate-bed delay-pic scan-pic">
        <Card rows={v.rows} picks={v.picks} su={su} live={v.burned && !running} onPick={(i, c) => {
          setSaved(false);
          up({ picks: v.rows.map((_, k) => (k !== i ? v.picks[k] : v.picks[k] === c ? undefined : c)) });
        }} />
      </div>
      <CalSteps steps={steps}>
        {!connected && <p className="muted-text">{t("Connect to this laser first (Laser panel), then come back here.")}</p>}
        <p className="muted-text">{t("If no block in a row is sharp, check the belts and the lens first: this can't make up for something loose.")}</p>
      </CalSteps>
    </div>
  );
}

/** The card as it's engraved; a block is picked by clicking it. */
function Card({ rows, picks, su, live, onPick }: { rows: CardRow[]; picks: (number | undefined)[]; su: Parameters<typeof fmtSpeed>[1]; live: boolean; onPick: (row: number, col: number) => void }) {
  const S = 3.4, left = 44, rowH = PITCH_Y * S + 13;
  return (
    <svg className={`delay-map scan-card${live ? "" : " idle"}`} viewBox={`${-left} -18 ${left + PITCH_X * S * COLUMNS} ${rowH * rows.length + 20}`}>
      {rows.length > 0 && Array.from({ length: COLUMNS }, (_, c) => <text key={c} className="scan-num" x={(c * PITCH_X + BLOCK_W / 2) * S} y={-6}>{c + 1}</text>)}
      {rows.map((r, i) => (
        <g key={i}>
          <text className="scan-speed" x={-10} y={i * rowH + (BLOCK_H * S) / 2 + 4}>{fmtSpeed(r.speed, su).split(" ")[0]}</text>
          {Array.from({ length: COLUMNS }, (_, c) => {
            const x = c * PITCH_X * S, y = i * rowH;
            return (
              <g key={c} className={`delay-cell${picks[i] === c ? " on" : ""}`} onClick={live ? () => onPick(i, c) : undefined}>
                <rect className="hit" x={x - 4} y={y - 4} width={BLOCK_W * S + 8} height={BLOCK_H * S + 18} rx={4} />
                {[0, 2, 4, 6].map((d) => <rect key={d} className="bar" x={x + d * S} y={y} width={S} height={BLOCK_H * S} />)}
                <text x={x + (BLOCK_W * S) / 2} y={y + BLOCK_H * S + 10}>{trial(r, c)}</text>
              </g>
            );
          })}
        </g>
      ))}
    </svg>
  );
}

/** What to look for: rows that miss each other, and rows that meet. */
function Looks() {
  const block = (x: number, off: number) =>
    [0, 16, 32].flatMap((d) => Array.from({ length: 9 }, (_, i) => <line key={`${d}-${i}`} x1={x + d + (i % 2 ? off : -off)} x2={x + d + 8 + (i % 2 ? off : -off)} y1={3 + i * 3.4} y2={3 + i * 3.4} />));
  return (
    <div className="scan-looks">
      <span><svg viewBox="-4 0 48 34">{block(0, 2.4)}</svg>{t("Ragged: not this one")}</span>
      <span><svg viewBox="-4 0 48 34">{block(0, 0)}</svg>{t("Sharp: this one")}</span>
    </div>
  );
}

/** Device Settings ▸ Work Area & Motion: the table itself. */
export function ScanOffsetFields({ m, up, calibrate }: { m: Machine; up: (p: Partial<Machine>) => void; calibrate?: () => void }) {
  const o = scanOffsetOf(m);
  const tubes = twoTubes(m);
  const [tube, setTube] = useState("");
  const second = tubes && tube === "2";
  const points = second ? o.points2 : o.points;
  const set = (p: ScanPoint[]) => up({ scanOffset: { ...o, ...(second ? { points2: p } : { points: p }) } });
  const change = (i: number, p: Partial<ScanPoint>) => set(points.map((q, k) => (k === i ? { ...q, ...p } : q)));
  const twice = new Set(points.map((p) => p.speed)).size < points.length;
  return (
    <section>
      <h3>{t("Scanning offset")}</h3>
      <Toggle label={t("Line up back-and-forth engraving")} value={o.on} onChange={(on) => up({ scanOffset: { ...o, on } })} hint={t("At speed, rows engraved to the left and to the right don't quite meet, so edges come out ragged. This moves each row by what the table gives for the layer's speed. Cuts and outlines stay where they are")} />
      {o.on && (
        <>
          {tubes && <Segmented<string> value={tube} onChange={setTube} options={[["", t("Laser 1")], ["2", t("Laser 2")]]} />}
          {points.map((p, i) => (
            <div key={i} className="scan-row">
              <Num label={t("Speed")} unit="mm/s" pick="layer.speed" value={p.speed} spin={false} min={1} step={50} onChange={(speed) => change(i, { speed })} />
              <Num label={t("Line shift")} unit="mm" value={p.shift} spin={false} min={-MOST} max={MOST} step={0.01} digits={3} onChange={(shift) => change(i, { shift })} hint={t("How much earlier each row starts. If edges get twice as ragged, change its sign")} />
              <Num label={t("Initial offset")} unit="mm" value={p.initial} spin={false} min={-MOST} max={MOST} step={0.01} digits={3} onChange={(initial) => change(i, { initial })} hint={t("Moves all of the engraving to the right (or to the left with −), to line it up with cuts. Usually 0")} />
              <button className="icon-btn" title={t("Remove")} aria-label={t("Remove")} onClick={() => set(points.filter((_, k) => k !== i))}>✕</button>
            </div>
          ))}
          {!points.length && <div className="muted-text">{t("The table is empty, so nothing is moved yet.")}</div>}
          {twice && <div className="warning">{t("Two lines have the same speed: only one of them is used.")}</div>}
          <div className="row">
            <button className="btn small" onClick={() => set([...points, nextPoint(points)])}>{t("Add a Speed")}</button>
            {calibrate && <button className="btn small" onClick={calibrate}>{t("Find It with a Test…")}</button>}
          </div>
          <div className="muted-text">{t("Speeds in between are worked out from the table.")}</div>
        </>
      )}
    </section>
  );
}
