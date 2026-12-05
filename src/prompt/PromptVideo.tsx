import { useLayoutEffect, useRef, useState } from "react";
import { AbsoluteFill, Audio, Composition, Easing, Img, OffthreadVideo, Series, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { useFontsReady } from "../shared/useFontsReady";
import { cameraPose } from "./camera.mjs";
import { defaults, metadata, type Project, type Scene } from "./project";

const looks = {
  cinema: { ground: "#10171c", paper: "#fff4dd", shadow: "#352d29", edge: "#ddae74", light: "#715747" },
  editorial: { ground: "#f3eee3", paper: "#221d1c", shadow: "#9b292c", edge: "#ed9378", light: "#ca4e41" },
  bold: { ground: "#202db2", paper: "#fffbed", shadow: "#818638", edge: "#f5ffab", light: "#c3df5f" },
};

type Style = Project["style"];

// Each section of the sculpture is sampled from the same curve. Shifting its phase
// between cuts lets the camera find a new silhouette without any external assets.
const Sculpture = ({ style, shot, phase, transform }: { style: Style; shot: number; phase: number; transform?: string }) => {
  const { width, height } = useVideoConfig();
  const unit = Math.min(width, height);
  const look = looks[style];
  const gradient = `plate-${shot}`;
  const angle = (style === "editorial" ? 17 : -21) + 5 * Math.sin(phase + shot);
  const x = width * (width > height ? 0.77 : 0.61);
  const y = height * (width > height ? 0.48 : 0.33);
  return <svg width={width} height={height} aria-hidden="true" style={{ transform, transformOrigin: "center" }}>
    <defs><linearGradient id={gradient} x2="0.92" y2="0.44">
      <stop stopColor={look.shadow} /><stop offset=".54" stopColor={look.light} /><stop offset="1" stopColor={look.edge} />
    </linearGradient></defs>
    <g transform={`translate(${x} ${y}) rotate(${angle}) scale(${unit / 1000})`}>
      {Array.from({ length: 38 }, (_, layer) => {
        const t = layer / 37;
        const radius = 230 + 75 * Math.cos(t * 5 + shot + phase);
        const offset = 90 * Math.sin(t * 4 + shot * 1.7 + phase);
        return <rect key={layer} x={offset - radius} y={200 - t * 490} width={2 * radius} height={130}
          rx={style === "bold" ? 16 : radius} ry={style === "bold" ? 12 : 65}
          fill={`url(#${gradient})`} stroke={look.edge} strokeOpacity={0.6} strokeWidth={1.8} />;
      })}
    </g>
  </svg>;
};

// Estimate the line count in ems, retaining large headlines for short Latin and Korean copy.
const textSize = (text: string, width: number, maxSize: number, lines: number) => {
  const ems = [...text].reduce((sum, char) => sum + (/^[\x20-\x7e]$/.test(char) ? 0.62 : 1.04), 0);
  return Math.min(maxSize, width * lines / Math.max(1, ems));
};

const Shot = ({ project, scene, index, fontsReady }: { project: Project; scene: Scene; index: number; fontsReady: boolean }) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const unit = Math.min(width, height);
  const wide = width > height;
  const phase = frame / Math.max(1, scene.frames - 1);
  const enter = interpolate(frame, [0, Math.max(1, Math.min(fps * 0.52, scene.frames / 3))], [0, 1], {
    easing: Easing.out(Easing.cubic), extrapolateLeft: "clamp", extrapolateRight: "clamp",
  });
  const { slug, style, copy } = project;
  const title = scene.title ? copy![scene.title] : "";
  const body = scene.body && copy![scene.body];
  const media = scene.image || scene.video;
  const look = looks[style];
  const textWidth = width * (wide ? 0.62 : 0.84);
  const serif = style !== "bold";
  const pose = scene.technique && cameraPose(scene.technique, phase);
  const transform = pose && `translateX(${pose.xPercent}%) scale(${pose.scale})`;
  const mediaStyle = { width: "100%", height: "100%", objectFit: "cover" as const, transform: transform ?? `scale(${1 + 0.035 * phase})` };
  const matte = style === "cinema" && wide;
  const textBlock = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  useLayoutEffect(() => {
    if (textBlock.current) setFit(Math.min(1, height * (matte ? 0.62 : 0.79) / textBlock.current.offsetHeight));
  }, [height, matte, textWidth, title, body, fontsReady]);
  const dense = title.length > 48 || (body && body.length > 120);
  const shade = dense ? `${look.ground} 10%, ${look.ground}f4 48%, transparent 85%` : `${look.ground} 5%, ${look.ground}e8 25%, transparent 73%`;
  return <AbsoluteFill style={{ backgroundColor: look.ground, color: media ? "#fff" : look.paper, overflow: "hidden" }}>
    {media ? <>
      {scene.video ? <OffthreadVideo muted src={staticFile(`${slug}/${media}`)} style={mediaStyle} /> : <Img src={staticFile(`${slug}/${media}`)} style={mediaStyle} />}
      {(title || body) && <AbsoluteFill style={{ background: `linear-gradient(${wide ? 70 : 0}deg, rgba(9,12,16,.94) 0%, rgba(9,12,16,.72) 45%, rgba(9,12,16,.08) 100%)` }} />}
    </> : <>
      <Sculpture style={style} shot={index} phase={pose ? 0 : phase} transform={transform} />
      <AbsoluteFill style={{ background: `linear-gradient(${wide && !dense ? 90 : 0}deg, ${shade})` }} />
    </>}
    {matte && <AbsoluteFill style={{ borderBlock: `${height * 0.128}px solid #080b0e` }} />}
    {project.logo && index === project.scenes.length - 1 && <Img src={staticFile(`${slug}/${project.logo}`)}
      style={{position: "absolute", left: "8.5%", top: "12%", width: unit * 0.18, height: unit * 0.08, objectFit: "contain", objectPosition: "left top"}} />}
    {(title || body) && <div ref={textBlock} style={{ position: "absolute", left: "8%", transformOrigin: "left bottom", transform: `scale(${fit})`, bottom: matte ? "20%" : "11%", width: textWidth, overflowWrap: "anywhere" }}>
      {title && <div style={{ fontFamily: serif ? '"Noto Serif KR", Georgia, serif' : '"Noto Sans KR", sans-serif', fontWeight: serif ? 600 : 500,
        fontSize: textSize(title, textWidth, unit * 0.102, 4.4), lineHeight: 1.18, letterSpacing: serif ? "-.045em" : "-.055em",
        transform: `translateY(${unit * 0.026 * (1 - enter)}px)`, textWrap: "balance" }}>
        {title}
      </div>}
      {body && <div style={{ marginTop: unit * 0.033, fontFamily: '"Noto Sans KR", sans-serif', fontWeight: 400,
        fontSize: textSize(body, textWidth, unit * 0.041, 6.2), lineHeight: 1.45, opacity: 0.74 + enter * 0.2 }}>{body}</div>}
    </div>}
  </AbsoluteFill>;
};

const PromptVideo = (project: Project) => {
  const fontsReady = useFontsReady();
  return <AbsoluteFill>
    <Series>{project.scenes.map((scene, index) => <Series.Sequence key={index} name={scene.title} durationInFrames={scene.frames} premountFor={15}>
      <Shot project={project} scene={scene} index={index} fontsReady={fontsReady} />
    </Series.Sequence>)}</Series>
    {project.music && <Audio src={staticFile(`${project.slug}/${project.music}`)} loop volume={project.voiceover ? 0.2 : 0.55} />}
    {project.voiceover && <Audio src={staticFile(`${project.slug}/${project.voiceover}`)} />}
  </AbsoluteFill>;
};

export const PromptComposition = () => <Composition id="PromptVideo" component={PromptVideo} defaultProps={defaults} calculateMetadata={metadata} />;
