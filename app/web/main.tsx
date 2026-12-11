import { type Dispatch, useEffect, useReducer, useState } from "react";
import { createRoot } from "react-dom/client";
import * as api from "./api.ts";
import { Home } from "./Home.tsx";
import { type AskedScreen, Montaje } from "./Montaje.tsx";
import { installed, oneEntry } from "./nav.ts";
import { type Action, initialState, reduce } from "./store.ts";

/**
 * `#/` is the home, `#/m/<slug>` a montaje at its own step,
 * `#/m/<slug>/nuevo|material|must|listen|music|guion|storyboard|style|draft|final` one of its screens whatever the step;
 * anything else (a malformed escape too) is the home.
 */
const route = (): { slug: string; screen?: AskedScreen } | null => {
  const m = location.hash.match(/^#\/m\/([^/]+)(?:\/(nuevo|material|must|listen|music|guion|storyboard|style|draft|final))?$/);
  try {
    return m ? { slug: decodeURIComponent(m[1]), ...(m[2] ? { screen: m[2] as AskedScreen } : {}) } : null;
  } catch {
    return null;
  }
};

/** After a drop, re-reads the montaje on screen; if the server restarted under it (session off), opens it again. */
async function reloadMontaje(slug: string, dispatch: Dispatch<Action>) {
  let detail = await api.getMontaje(slug);
  if (detail.session.state === "off") {
    await api.openMontaje(slug);
    detail = await api.getMontaje(slug);
  }
  dispatch({ type: "loaded", slug, detail });
}

function Closed({ title, text }: { title: string; text: string }) {
  return (
    <>
      <div className="bg" />
      <div className="app">
        <main className="closed glass">
          <div>
            <h1>{title}</h1>
            <p className="muted">{text}</p>
          </div>
        </main>
      </div>
    </>
  );
}

function App() {
  const [state, dispatch] = useReducer(reduce, initialState);
  const [at, setAt] = useState(route);
  const slug = at?.slug;

  useEffect(() => {
    const onHash = () => setAt(route());
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);

  // one stream for everything; after a drop, re-read what is on screen in case events were missed
  useEffect(() => {
    if (state.quit) return;
    api.onForbidden(() => dispatch({ type: "stale", stale: true }));
    return api.listen(
      dispatch,
      () => {
        const current = route()?.slug;
        if (current) reloadMontaje(current, dispatch).catch(() => {});
        else api.listCollections().then((data) => dispatch({ type: "collections-list", data }), () => {});
      },
      (stale) => dispatch({ type: "stale", stale }),
    );
  }, [state.quit]);

  // Salir (here or in another window) closes the window when the browser lets it (nav.ts); if not, it says so. A
  // restart's quit leaves it open
  useEffect(() => {
    if (state.closing) window.close();
  }, [state.closing]);

  if (state.quit) return <Closed title="Has salido de OboMontajes" text={`Ya puedes cerrar esta ${installed() ? "ventana" : "pestaña"}.`} />;
  if (state.stale) return <Closed title="OboMontajes se ha reiniciado" text="Vuelve a abrir OboMontajes para seguir." />;
  return slug ? (
    <Montaje key={slug} slug={slug} asked={at?.screen} view={state.montajes[slug]} renders={state.renders[slug]} dispatch={dispatch} />
  ) : (
    <Home view={state} dispatch={dispatch} onQuit={() => dispatch({ type: "quit", close: true })} />
  );
}

oneEntry();
createRoot(document.getElementById("root")!).render(<App />);

// installed, the offline page when the server is down (public/sw.js); only the built web: the dev server has no
// /offline.html of its own
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
