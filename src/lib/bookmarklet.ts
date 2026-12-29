/**
 * Grimoire Bookmarklet URL Generator
 *
 * The generated bookmarklet runs in the saved page's context, where that page's
 * scripts can read and replace anything it uses. It therefore carries no secret:
 * it only opens a Grimoire window with the page details in the URL fragment, and
 * the user confirms the save there. A top-level window also keeps working on
 * pages whose content security policy blocks requests and frames.
 */

const DEFAULT_DAEMON_URL = "http://127.0.0.1:3210";

const BOOKMARKLET_TEMPLATE = `!function(){var p=JSON.stringify({url:window.location.href,title:document.title.slice(0,2e3),selected_text:(window.getSelection()?.toString()||"").slice(0,1e4)});window.open(__DAEMON_URL_JSON__+"/capture/bookmarklet#"+encodeURIComponent(p),"grimoire_capture_"+Date.now(),"popup,width=420,height=360")||window.alert("Allow popups for this page to save it to Grimoire")}();`;

/**
 * Generate the bookmarklet javascript: URI for a daemon.
 */
export function generateBookmarkletUrl(daemonUrl = DEFAULT_DAEMON_URL): string {
  // The browser percent-decodes javascript: URIs before running them.
  const target = JSON.stringify(daemonUrl).replace(/%/g, "%25");
  return `javascript:${BOOKMARKLET_TEMPLATE.replace("__DAEMON_URL_JSON__", () => target)}`;
}
