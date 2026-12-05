/**
 * HeightSelector — height picker with ft/in ↔ cm unit switch.
 *
 * Internal storage is always cm; the toggle changes only what is DRAWN.
 * It used to round-trip the value through ft/in on every switch, which
 * quietly moved the stored height by up to half an inch each time.
 */
import ScrollWheel from './ScrollWheel';
import UnitSwitch from './UnitSwitch.jsx';

const CM_MIN = 120;
const CM_MAX = 230;
const FT_MIN = 3;  // 3 ft
const FT_MAX = 7;  // 7 ft
const IN_MIN = 0;
const IN_MAX = 11;

/* ── Conversion helpers ── */
function cmToFtIn(cm) {
  const totalIn = cm / 2.54;
  return { ft: Math.floor(totalIn / 12), inches: Math.round(totalIn % 12) };
}

function ftInToCm(ft, inches) {
  return Math.round((ft * 12 + inches) * 2.54);
}

export default function HeightSelector({ value, onChange, t, unit, onUnitChange }) {
  const cmVal = Number(value) || 170;
  const { ft, inches } = cmToFtIn(cmVal);

  return (
    <div>
      {/* No "Height" caption here: the question above already asks it. */}
      <UnitSwitch t={t} label="Height unit" value={unit} onChange={onUnitChange}
        options={[['ft_in', 'ft / in'], ['cm', 'cm']]} />

      {/* Wheel(s) */}
      {unit === 'ft_in' ? (
        <div className="flex gap-2 items-center justify-center">
          {/* Feet */}
          <div className="flex-1 flex flex-col items-center">
            <ScrollWheel
              value={ft}
              onChange={(newFt) => onChange(ftInToCm(newFt, inches))}
              min={FT_MIN}
              max={FT_MAX}
              formatItem={(v) => `${v}`}
              label="Feet"
              style={{ background: 'transparent' }}
            />
            <div
              className="font-grotesk text-[11px] uppercase tracking-[.14em] mt-1"
              style={{ color: t.faint }}
            >
              ft
            </div>
          </div>

          <div
            className="font-grotesk text-lg font-bold pb-5"
            style={{ color: t.faint }}
          >
            '
          </div>

          {/* Inches */}
          <div className="flex-1 flex flex-col items-center">
            <ScrollWheel
              value={inches}
              onChange={(newIn) => onChange(ftInToCm(ft, newIn))}
              min={IN_MIN}
              max={IN_MAX}
              formatItem={(v) => `${v}`}
              label="Inches"
              style={{ background: 'transparent' }}
            />
            <div
              className="font-grotesk text-[11px] uppercase tracking-[.14em] mt-1"
              style={{ color: t.faint }}
            >
              in
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center">
          <ScrollWheel
            value={cmVal}
            onChange={onChange}
            min={CM_MIN}
            max={CM_MAX}
            formatItem={(v) => `${v}`}
            label="Height in centimetres"
            style={{ background: 'transparent' }}
          />
          <div
            className="font-grotesk text-[11px] uppercase tracking-[.14em] mt-1"
            style={{ color: t.faint }}
          >
            cm
          </div>
        </div>
      )}
    </div>
  );
}
