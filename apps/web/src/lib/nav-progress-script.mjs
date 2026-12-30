/**
 * Answers every link press at once: a thin bar across the top of the screen
 * while the next page loads (the style is in app/globals.css, under
 * html[data-navigating]).
 *
 * It is plain script, run inline before the page's own JavaScript, so it
 * works even for a press made while a phone is still loading the app; that
 * press is an ordinary page load, and the bar shows until the new page
 * replaces this one. Once the app runs, NavProgressDone
 * (components/nav-progress-done.tsx) clears it when the address changes.
 *
 * It listens on the window, last of all, so a press another handler stopped
 * (the unsaved-changes guard asking first) never starts it. Presses that do
 * not load another page here are left alone: new tabs, modifier keys,
 * downloads, other sites, a jump within this page, and files or API
 * addresses that download rather than navigate. Ten seconds is the most it
 * stays, should a press turn out to go nowhere.
 */
export const NAV_PROGRESS_SCRIPT =
	'(function(){var d=document.documentElement,t;function done(){d.removeAttribute("data-navigating");clearTimeout(t);}window.addEventListener("click",function(e){if(e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;var a=e.target&&e.target.closest&&e.target.closest("a[href]");if(!a||(a.target&&a.target!=="_self")||a.hasAttribute("download"))return;var u=new URL(a.href,location.href);if(u.origin!==location.origin)return;if(u.pathname===location.pathname&&u.search===location.search)return;if(/^\\/api\\//.test(u.pathname)||/\\.[a-z0-9]{2,4}$/i.test(u.pathname))return;d.setAttribute("data-navigating","");clearTimeout(t);t=setTimeout(done,10000);});window.addEventListener("pageshow",done);})();';
