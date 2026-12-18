import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { resolveTitle } from "../../../utils/titulosPestana";

function DocumentTitle() {
  const { pathname } = useLocation();

  useEffect(() => {
    document.title = resolveTitle(pathname);
  }, [pathname]);

  return null;
}

export default DocumentTitle;
