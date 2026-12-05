import React, { createContext, useContext } from "react";
import { staticFile } from "remotion";
import { parseCopyTable } from "./copy-table.mjs";

export { parseCopyTable };

// On-screen copy is not kept in git. It lives in public/<slug>/copy.md (git-ignored): any markdown
// table whose rows are `| key | text |` (a header row "키 | 문구" or "key | text" is skipped).
// Compositions load it through calculateMetadata. Notion keeps a reference copy only.
export type Copy = Record<string, string>;
export type CopyProps = { copy: Copy };

const CopyContext = createContext<Copy | null>(null);

export const useCopy = (): Copy => {
  const copy = useContext(CopyContext);
  if (!copy) throw new Error("copy not loaded: wrap the composition with withCopy()");
  return copy;
};

export const loadCopy = async (slug: string, keys: readonly string[]): Promise<Copy> => {
  const res = await fetch(staticFile(`${slug}/copy.md`));
  if (!res.ok) throw new Error(`public/${slug}/copy.md missing - create it (table: | key | text |)`);
  const copy = parseCopyTable(await res.text());
  const missing = keys.filter((k) => !copy[k]);
  if (missing.length) throw new Error(`copy.md for ${slug} is missing keys: ${missing.join(", ")}`);
  return copy;
};

/** Composition wrapper: copy arrives as a prop (from calculateMetadata) and is provided to every scene. */
export const withCopy = (Inner: React.FC): React.FC<CopyProps> => {
  const Wrapped: React.FC<CopyProps> = ({ copy }) => (
    <CopyContext.Provider value={copy}>
      <Inner />
    </CopyContext.Provider>
  );
  Wrapped.displayName = `withCopy(${Inner.displayName ?? Inner.name})`;
  return Wrapped;
};
