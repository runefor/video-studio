import React from "react";
import { CalculateMetadataFunction, Composition, Folder } from "remotion";
import { CopyProps, loadCopy, withCopy } from "../../shared/copy";
import { A, ConceptA } from "./v2/ConceptA";
import { B, ConceptB } from "./v2/ConceptB";
import { ConceptD, D } from "./v2/ConceptD";
import { ConceptH, HN } from "./v2/ConceptH";
import { ConceptS, S } from "./v2/ConceptS";
import { COPY_KEYS } from "./copy-keys";
import {
  VIDEO_FPS,
  VIDEO_HEIGHT,
  VIDEO_TOTAL_FRAMES,
  VIDEO_WIDTH,
} from "./v1/config";
import { TeaserComposition } from "./v1/TeaserComposition";

const size = { fps: VIDEO_FPS, width: VIDEO_WIDTH, height: VIDEO_HEIGHT };

const t01 = {
  defaultProps: { copy: {} } as CopyProps,
  calculateMetadata: (async () => ({
    props: { copy: await loadCopy("teaser-01", COPY_KEYS) },
  })) satisfies CalculateMetadataFunction<CopyProps>,
  ...size,
};

const Teaser = withCopy(TeaserComposition);
const T01A = withCopy(ConceptA);
const T01B = withCopy(ConceptB);
const T01D = withCopy(ConceptD);
const T01H = withCopy(ConceptH);
const T01S = withCopy(ConceptS);

export const Teaser01Compositions: React.FC = () => (
  <Folder name="teaser-01">
    <Composition id="Teaser01" component={Teaser} durationInFrames={VIDEO_TOTAL_FRAMES} {...t01} />
    <Composition id="T01-A-Convergence" component={T01A} durationInFrames={A.total} {...t01} />
    <Composition id="T01-B-Ascension" component={T01B} durationInFrames={B.total} {...t01} />
    <Composition id="T01-D-Name" component={T01D} durationInFrames={D.total} {...t01} />
    <Composition id="T01-H-Human" component={T01H} durationInFrames={HN.total} {...t01} />
    <Composition id="T01-S-Short" component={T01S} durationInFrames={S.total} {...t01} />
  </Folder>
);
