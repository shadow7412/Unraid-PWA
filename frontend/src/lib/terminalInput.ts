// A remote PTY has already consumed the original text. A browser spelling
// replacement cannot safely edit that stream (the shell may not even be at a prompt).
export function disableTerminalCorrections(host: HTMLElement, textarea: HTMLTextAreaElement) {
  textarea.setAttribute("autocorrect","off");
  textarea.setAttribute("autocapitalize","none");
  textarea.setAttribute("autocomplete","off");
  textarea.setAttribute("writingsuggestions","false");
  textarea.spellcheck = false;
  let previous = textarea.value;
  const correction = (event: InputEvent) => event.target === textarea &&
    event.inputType === "insertReplacementText" && !event.isComposing;
  const before = (event: InputEvent) => {
    if (event.target !== textarea) return;
    previous = textarea.value;
    if (correction(event) && event.cancelable) event.preventDefault();
  };
  const input = (event: Event) => {
    if (!(event instanceof InputEvent) || event.target !== textarea) return;
    if (correction(event)) {
      // Non-cancelable mobile input: restore the pre-edit value before xterm's
      // queued IME-diff processing can treat the replacement as appended text.
      textarea.value = previous;
      event.stopImmediatePropagation();
    } else previous = textarea.value;
  };
  host.addEventListener("beforeinput",before,true);
  host.addEventListener("input",input,true);
  return () => {
    host.removeEventListener("beforeinput",before,true);
    host.removeEventListener("input",input,true);
  };
}

export type TerminalModifiers = {ctrl:boolean;alt:boolean};
export function terminalModifiedInput(value: string, {ctrl,alt}: TerminalModifiers) {
  if (!ctrl && !alt) return value;
  const arrow = /^\x1b[\[O]([ABCD])$/.exec(value);
  if (arrow) return `\x1b[1;${1+(ctrl?4:0)+(alt?2:0)}${arrow[1]}`;
  // Transform a single key only, never truncate a paste or composed string.
  if (ctrl && value.length === 1) {
    const code = value.charCodeAt(0);
    if ((code >= 64 && code <= 95) || (code >= 97 && code <= 122)) value = String.fromCharCode(code & 31);
    else if (value === " ") value = "\x00";
    else if (value === "?") value = "\x7f";
  }
  return alt && value.length === 1 ? "\x1b"+value : value;
}
