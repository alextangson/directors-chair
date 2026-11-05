import { useCallback, useEffect, useState } from "react";
import { parseRouteHash, routeHash, routeUrl, type Route } from "./routes";

export function useAppRoute() {
  const [route, setRoute] = useState<Route>(() => parseRouteHash(window.location.hash));

  useEffect(() => {
    const sync = () => {
      const next = parseRouteHash(window.location.hash);
      setRoute((current) => routeHash(current) === routeHash(next) ? current : next);
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    sync();
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  const navigate = useCallback((next: Route) => {
    if (window.location.hash !== routeHash(next)) {
      // 记下来处：返回按钮据此决定退一格历史还是去兜底页（back-nav.ts）
      window.history.pushState({ ac: 1, from: window.location.hash || "#/" }, "", routeUrl(next, window.location));
    }
    setRoute((current) => routeHash(current) === routeHash(next) ? current : next);
  }, []);

  return [route, navigate] as const;
}
