import { useEffect, useState } from "react";
import { COLORS, ICONS, type Look } from "../lib/look";

/** Black logos would vanish on the dark sidebar, so those get a light tile. */
const dark = new Map<string, boolean>();
function isDark(img: HTMLImageElement): boolean {
  const c = document.createElement("canvas");
  c.width = c.height = 16;
  const g = c.getContext("2d")!;
  g.drawImage(img, 0, 0, 16, 16);
  const px = g.getImageData(0, 0, 16, 16).data;
  let light = 0;
  let solid = 0;
  for (let i = 0; i < px.length; i += 4) {
    light += (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) * (px[i + 3] / 255);
    solid += px[i + 3] / 255;
  }
  // One that fills its whole square brings its own background.
  return solid > 0 && solid < 240 && light / solid < 70;
}

function SiteIcon({ src, size }: { src: string; size: number }) {
  const [tile, setTile] = useState(dark.get(src) ?? false);
  useEffect(() => setTile(dark.get(src) ?? false), [src]);
  return (
    <img
      src={src} width={size} height={size} alt="" draggable={false} className={`project-icon site-icon ${tile ? "tile" : ""}`}
      onLoad={(e) => {
        if (!dark.has(src)) dark.set(src, isDark(e.currentTarget));
        setTile(dark.get(src)!);
      }}
    />
  );
}

export function ProjectIcon({ look, size = 16 }: { look: Look; size?: number }) {
  if (look.icon === "site" && look.favicon) return <SiteIcon src={look.favicon} size={size} />;
  const Icon = ICONS[look.icon] ?? ICONS.box;
  return <Icon size={size} weight="fill" color={COLORS[look.color]} className="project-icon" aria-hidden />;
}

/** `pending`: a website icon can still be found, once a request has a URL. */
export function LookPicker({ look, onChange, pending }: { look: Look; onChange: (l: Look) => void; pending: boolean }) {
  const site = look.icon === "site" && (pending || !!look.favicon);
  // Until there is a website icon, the box shows in the chosen color.
  const colored = !(site && look.favicon);
  return (
    <div className="look">
      {(look.favicon || pending) && (
        <button type="button" className="use-site" role="switch" aria-checked={site} onClick={() => onChange({ ...look, icon: site ? "box" : "site" })}>
          <ProjectIcon look={{ ...look, icon: "site" }} size={18} />Website Icon{!look.favicon && <span className="hint">Added once a request has a URL</span>}<span className="switch"><i /></span>
        </button>
      )}
      <div className="swatches" role="radiogroup" aria-label="Color">
        {Object.entries(COLORS).map(([name, value]) => (
          <button key={name} type="button" role="radio" aria-checked={colored && look.color === name} aria-label={name} title={name} onClick={() => onChange({ ...look, icon: colored ? look.icon : "box", color: name })}>
            <i style={{ background: value, color: value }} />
          </button>
        ))}
      </div>
      <div className="glyphs" role="radiogroup" aria-label="Icon">
        {Object.keys(ICONS).map((icon) => (
          <button key={icon} type="button" role="radio" aria-checked={look.icon === icon} aria-label={icon} title={icon} onClick={() => onChange({ ...look, icon })}>
            <ProjectIcon size={20} look={{ icon, color: look.icon === icon ? look.color : "gray" }} />
          </button>
        ))}
      </div>
    </div>
  );
}
