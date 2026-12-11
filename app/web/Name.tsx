import { useRef, useState } from "react";
import { NAME_CLOSED, NAME_MAX, type NameEvent, type NameState, nameKey, nameStep } from "./home.ts";

/**
 * A montaje's name that the user can change where they read it: a click turns it into a text field. Enter or leaving
 * the field saves, Escape cancels (`nameStep`). A refusal (tm's, or an empty or too long name) stays under the field
 * until they fix it or cancel. `startOpen`: it opens as a field at once (Inicio's «Renombrar»), and `onClosed` says
 * when it is text again.
 */
export function EditableName({
  name,
  onSave,
  label,
  startOpen,
  onClosed,
}: {
  name: string;
  onSave: (title: string) => Promise<unknown>;
  label?: string;
  startOpen?: boolean;
  onClosed?: () => void;
}) {
  const [state, setState] = useState<NameState>(() => (startOpen ? nameStep(NAME_CLOSED, { type: "open" }, name).state : NAME_CLOSED));
  // the state the next event starts from, even before React renders it (Enter, then the blur of the disabled field)
  const now = useRef(state);
  const step = (ev: NameEvent) => {
    const { state: next, save } = nameStep(now.current, ev, name);
    now.current = next;
    setState(next);
    if (!next.editing) onClosed?.();
    if (save) {
      onSave(save).then(
        () => step({ type: "saved" }),
        (e: Error) => step({ type: "refused", error: e.message }),
      );
    }
  };

  if (!state.editing) {
    if (startOpen) return <>{name}</>;
    return (
      <button className="name-edit" type="button" onClick={() => step({ type: "open" })} title="Cambiar el nombre" aria-label={`${name}: cambiar el nombre`}>
        {name}
      </button>
    );
  }
  return (
    <span className="name-field">
      <input
        className="field"
        value={state.text}
        maxLength={NAME_MAX}
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => step({ type: "type", text: e.target.value })}
        onKeyDown={(e) => {
          if (!nameKey(e.key, e.nativeEvent.isComposing)) return;
          e.preventDefault();
          step({ type: "key", key: e.key, composing: e.nativeEvent.isComposing });
        }}
        onBlur={() => step({ type: "blur" })}
        readOnly={state.busy}
        aria-label={label ?? "Nombre del montaje"}
        aria-invalid={!!state.error}
      />
      {state.error && (
        <span className="error" role="alert">
          {state.error}
        </span>
      )}
    </span>
  );
}
