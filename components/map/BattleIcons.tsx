import type { ComponentType, ReactNode } from "react";
import type { StampKind } from "@/types/war";

/*
 * One family of combat silhouettes on a 64-unit grid. Every glyph is painted
 * twice: first fattened in bone white, then in ink on top. The rim that is left
 * is what keeps a black icon legible over forest, ocean and near-black chrome.
 */
const INK = "#0a0c0f";
const RIM = "#f7f4ec";
/** Rounds every ink corner by the same half unit. */
const SOFTEN = 1.4;
const RIM_WIDTH = 2.6;
/** Two units of slack so no rim is ever clipped. */
const VIEW_BOX = "-2 -2 68 68";

interface IconProps {
  className?: string;
  size?: number;
}

/** A limb or barrel: an open path with a thickness. */
interface Bar {
  d: string;
  w: number;
}

interface GlyphProps extends IconProps {
  /** Closed ink shapes. */
  shapes?: readonly string[];
  bars?: readonly Bar[];
  /** Drawn over the ink: wheels, seams, embers. */
  children?: ReactNode;
}

function Glyph({ shapes = [], bars = [], children, className, size = 24 }: GlyphProps) {
  return (
    <svg
      viewBox={VIEW_BOX}
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
      fill="none"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <g fill={RIM} stroke={RIM}>
        {shapes.map((d) => (
          <path key={d} d={d} strokeWidth={SOFTEN + RIM_WIDTH * 2} />
        ))}
        {bars.map((bar) => (
          <path key={bar.d} d={bar.d} fill="none" strokeWidth={bar.w + RIM_WIDTH * 2} />
        ))}
      </g>
      <g fill={INK} stroke={INK}>
        {shapes.map((d) => (
          <path key={d} d={d} strokeWidth={SOFTEN} />
        ))}
        {bars.map((bar) => (
          <path key={bar.d} d={bar.d} fill="none" strokeWidth={bar.w} />
        ))}
      </g>
      {children}
    </svg>
  );
}

function Explosion(props: IconProps) {
  return (
    <Glyph
      {...props}
      shapes={[
        "M32 4 L37.2 16.6 L48.6 7.4 L46.6 20.4 L59.6 19.2 L50.4 29.4 L61 36.2 L48.4 39 L54.4 52 L41.2 46.6 L37.4 60 L30 48.6 L19 57.6 L19.4 44.4 L5.6 46.4 L14.6 35.6 L3.6 27 L16.8 24.4 L11 11.4 L24.6 17.2 Z",
      ]}
    >
      <path
        fill="#ff6a13"
        d="M32.4 13.6 L36 23 L44.2 16.8 L42.6 25.6 L51.4 26.2 L44.8 32 L51.6 36.8 L42.8 37.4 L45 45.4 L37.4 41.2 L34.4 50.4 L30 42.2 L22.6 47.4 L23.4 39.4 L13.6 39.6 L20.6 33.8 L13.4 28.6 L22.4 27.8 L19.6 19.6 L27.6 23.6 Z"
      />
      <path
        fill="#ffd23f"
        d="M32.4 21.6 L34.8 27.4 L39.8 24.4 L38.8 29.8 L44.2 32.2 L38.8 34.6 L39 39.8 L34.4 37.2 L31.2 42 L29 36.8 L23.4 37.6 L26.2 33 L21.8 29.6 L27.4 28.8 L26.8 23.8 L30.4 26.6 Z"
      />
      <circle cx="32.4" cy="32" r="3.6" fill="#fff8dc" />
    </Glyph>
  );
}

/** One upright sword; the pair is this drawn twice, turned either way. */
const SWORD_BLADE = "M32 1.5 L35.6 8 V42 H28.4 V8 Z";
const SWORD_GUARD = "M22.5 42 H41.5 V46.4 H22.5 Z";
const SWORD_GRIP = "M29.8 46.4 H34.2 V55 H29.8 Z";
const SWORD_POMMEL = "M32 54.4 A3.9 3.9 0 1 1 31.99 54.4 Z";
const SWORD = [SWORD_BLADE, SWORD_GUARD, SWORD_GRIP, SWORD_POMMEL];

function Sword({ turn }: { turn: number }) {
  return (
    <g transform={`rotate(${turn} 32 34)`} strokeLinejoin="round">
      <g fill={RIM} stroke={RIM} strokeWidth={SOFTEN + RIM_WIDTH * 2}>
        {SWORD.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      <g fill={INK} stroke={INK} strokeWidth={SOFTEN}>
        {SWORD.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
      <path d="M32 9 V38" stroke={RIM} strokeWidth="1.5" strokeLinecap="round" />
    </g>
  );
}

function Clash({ className, size = 24 }: IconProps) {
  return (
    <svg
      viewBox={VIEW_BOX}
      width={size}
      height={size}
      className={className}
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      <Sword turn={-45} />
      <Sword turn={45} />
    </svg>
  );
}

function Aircraft(props: IconProps) {
  return (
    <Glyph
      {...props}
      shapes={[
        // Fuselage
        "M32 3.5 C34.6 3.5 36 7.5 36 12 V40 L34 57 L32 60.5 L30 57 L28 40 V12 C28 7.5 29.4 3.5 32 3.5 Z",
        // Wings
        "M36 20.5 L58.6 26.6 Q62 27.8 61.8 30.8 Q61.6 33.4 58.6 33.8 L36 37 H28 L5.4 33.8 Q2.4 33.4 2.2 30.8 Q2 27.8 5.4 26.6 L28 20.5 Z",
        // Engine nacelles
        "M43 16.4 Q43 12.6 46 12.6 Q49 12.6 49 16.4 V35.6 L46 40.4 L43 35.6 Z",
        "M21 16.4 Q21 12.6 18 12.6 Q15 12.6 15 16.4 V35.6 L18 40.4 L21 35.6 Z",
        // Tailplane
        "M33 48.6 L44.4 53.2 Q45.8 54 45.4 55.6 Q45 57 43.4 57 H20.6 Q19 57 18.6 55.6 Q18.2 54 19.6 53.2 L31 48.6 Z",
      ]}
    >
      <path d="M32 10.4 V15.6" stroke={RIM} strokeWidth="3.2" />
      <path d="M32 47 V54" stroke={RIM} strokeWidth="1.5" />
    </Glyph>
  );
}

function Tank(props: IconProps) {
  return (
    <Glyph
      {...props}
      shapes={[
        // Running gear
        "M10.5 41 H53.5 Q59.6 41 58.6 46 Q58.2 47.6 56.8 49.2 L53 53.6 Q50.8 56 47.6 56 H16.4 Q13.2 56 11 53.6 L7.2 49.2 Q5.8 47.6 5.4 46 Q4.4 41 10.5 41 Z",
        // Hull
        "M6.5 38.4 L10.4 30.4 H50.4 L58.5 36 V38.4 Z",
        // Turret and cupola
        "M16.6 29 L19.4 19.2 Q20.2 17 22.6 17 H36.6 Q39.4 17 40.8 19.4 L45 29 Z",
        "M23.4 13 H31 V17 H23.4 Z",
        // Muzzle brake
        "M57 18.9 H61.4 V25.5 H57 Z",
      ]}
      bars={[{ d: "M42 22.2 H58", w: 4.2 }]}
    >
      <path d="M7.5 39.8 H57" stroke={RIM} strokeWidth="1.7" strokeLinecap="butt" />
      {[17, 27, 37, 47].map((x) => (
        <circle key={x} cx={x} cy="48.4" r="3.1" fill={INK} stroke={RIM} strokeWidth="1.8" />
      ))}
    </Glyph>
  );
}

function Ship(props: IconProps) {
  return (
    <Glyph
      {...props}
      shapes={[
        // Long low hull, raked bow and cut-away stern
        "M2.6 43.4 H46 L62 39.6 L54.8 51.4 Q53.4 53.6 50.6 53.6 H11.4 Q8 53.6 6.6 50.8 Z",
        // Stepped bridge
        "M25.6 42 V34 H29 V26 H39.4 L40.6 34 H43.4 V42 Z",
        // Raked funnel
        "M17.6 42 L16.4 29.6 H22 L23.4 42 Z",
        // Gun houses, fore and aft
        "M46.2 42 V36.6 H52 L54.8 40.4 Z",
        "M14.4 42 V36.6 H9 L6.4 42 Z",
        // Ensign, so the mast never reads as a cross
        "M34.4 9.6 L23.6 13.2 L34.4 16.8 Z",
      ]}
      bars={[
        { d: "M34.8 26 V9.6", w: 2.4 },
        { d: "M50.4 37.4 L61.6 32.4", w: 2.6 },
        { d: "M10.6 37.4 L1.8 33.4", w: 2.6 },
      ]}
    >
      <path d="M31.4 30 H37.8" stroke={RIM} strokeWidth="2.2" strokeLinecap="butt" />
      <path d="M7.6 48.6 H55.6" stroke={RIM} strokeWidth="1.7" strokeLinecap="butt" />
    </Glyph>
  );
}

function Artillery(props: IconProps) {
  return (
    <Glyph
      {...props}
      shapes={[
        // Breech
        "M11 33.6 L19.6 28.8 L23.2 35.4 L14.6 40.2 Z",
        // Gun shield
        "M29.4 15.4 L34.8 13.2 L43 40 L37.4 41.6 Z",
      ]}
      bars={[
        { d: "M18 34 L57.4 11.8", w: 5 },
        { d: "M56.4 12.4 L58.8 11", w: 7.4 },
        // Trail and spade
        { d: "M27 43 L5.6 54.4", w: 5 },
        { d: "M3.6 49.6 L8.2 58.4", w: 3.4 },
      ]}
    >
      <circle cx="31" cy="45" r="13.4" fill={INK} stroke={RIM} strokeWidth={RIM_WIDTH} />
      <circle cx="31" cy="45" r="8" stroke={RIM} strokeWidth="1.8" />
      <path
        d="M31 37 V53 M23 45 H39 M25.4 39.4 L36.6 50.6 M36.6 39.4 L25.4 50.6"
        stroke={RIM}
        strokeWidth="1.3"
        strokeLinecap="butt"
      />
      <circle cx="31" cy="45" r="2.8" fill={INK} stroke={RIM} strokeWidth="1.6" />
    </Glyph>
  );
}

function Infantry(props: IconProps) {
  return (
    <Glyph
      {...props}
      shapes={[
        // Helmet over the head
        "M23.4 14.6 Q23.6 5 32.6 5 Q41 5 41.8 13.4 L44 16.4 H22.4 Z",
        "M27 16.4 H39.4 V19.6 Q38.6 24 34 24 H30.6 Q27 24 27 19.6 Z",
        // Pack
        "M14.4 26.8 Q14.4 24.6 16.6 24.6 H21.6 V39 H16.6 Q14.4 39 14.4 36.8 Z",
        // Torso
        "M24 25.6 H35 Q38.4 26 38 30 L35 43 H22.6 Z",
      ]}
      bars={[
        { d: "M31.6 42.6 L39.4 48 L38.4 58 L43.4 58", w: 5.6 },
        { d: "M26 42.6 L22.4 50.4 L12.6 56.4 L12 60", w: 5.6 },
        { d: "M21.6 38.8 L31 34.6", w: 5.4 },
        { d: "M28 36 L55 24", w: 3.4 },
        { d: "M54 24.4 L61.4 21.2", w: 1.8 },
      ]}
    >
      <path d="M33.4 28.6 L37 36.4 L44 30.8" stroke={RIM} strokeWidth="6.8" />
      <path d="M33.4 28.6 L37 36.4 L44 30.8" stroke={INK} strokeWidth="4.2" />
    </Glyph>
  );
}

function Siege(props: IconProps) {
  return (
    <Glyph
      {...props}
      shapes={[
        // Keep with three merlons, wider at the foot
        "M17.6 11 H24.4 V16 H28.6 V11 H35.4 V16 H39.6 V11 H46.4 V22.4 L43.4 25.4 V38 L47.4 44 H16.6 L20.6 38 V25.4 L17.6 22.4 Z",
        // Pincer arrowheads
        "M26.6 58 L17 52 L16.6 62 Z",
        "M37.4 58 L47 52 L47.4 62 Z",
      ]}
      bars={[
        { d: "M13 5 C2 15 0.4 34 6.8 46 Q10.4 52.8 16.4 56.4", w: 4 },
        { d: "M51 5 C62 15 63.6 34 57.2 46 Q53.6 52.8 47.6 56.4", w: 4 },
      ]}
    >
      <path d="M28.2 44.8 V36.4 Q28.2 32.4 32 32.4 Q35.8 32.4 35.8 36.4 V44.8 Z" fill={RIM} />
    </Glyph>
  );
}

export const BATTLE_ICONS: Record<
  StampKind,
  { label: string; Icon: ComponentType<{ className?: string; size?: number }> }
> = {
  explosion: { label: "Explosion", Icon: Explosion },
  clash: { label: "Clash", Icon: Clash },
  aircraft: { label: "Aircraft", Icon: Aircraft },
  tank: { label: "Tank", Icon: Tank },
  ship: { label: "Warship", Icon: Ship },
  artillery: { label: "Artillery", Icon: Artillery },
  infantry: { label: "Infantry", Icon: Infantry },
  siege: { label: "Siege", Icon: Siege },
};

export function BattleIcon({
  kind,
  size,
  className,
}: {
  kind: StampKind;
  size?: number;
  className?: string;
}) {
  const { Icon } = BATTLE_ICONS[kind];
  return <Icon size={size} className={className} />;
}
