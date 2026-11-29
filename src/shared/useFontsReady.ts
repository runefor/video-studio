import { useEffect, useState } from "react";
import { continueRender, delayRender } from "remotion";

/**
 * Waits for web fonts (`Noto Serif KR` / `Noto Sans KR`) with a 5s safety cap
 * so offline or slow environments never hang Remotion rendering.
 */
export const useFontsReady = (): boolean => {
  const [ready, setReady] = useState(false);
  const [handle] = useState(() =>
    delayRender("Waiting for Korean cinema web fonts")
  );

  useEffect(() => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      setReady(true);
      continueRender(handle);
    };

    const timer = setTimeout(finish, 5000);

    if (typeof document !== "undefined" && document.fonts?.ready) {
      document.fonts.ready.then(finish).catch(finish);
    } else {
      finish();
    }

    return () => {
      clearTimeout(timer);
    };
  }, [handle]);

  return ready;
};
