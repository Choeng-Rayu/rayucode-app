import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { Check, Clock, Loader2, Smartphone, TriangleAlert, Unplug, WifiOff } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";

import { cn } from "../helpers/cn";
import type { PhoneControl, PhoneState } from "./phone-control";
import { PHONE_RIGHTS, timeAgo, type PairedPhone } from "./phone-status";

/** What the page is for, under its title. */
export const PHONE_INTRO =
  "See and steer your chats from your phone. The AI and your files stay on this computer.";

/** The question can come up right where the user is about to click. */
const TOO_FAST_MS = 600;

/** The button and the switch of the app, so that this page looks like its other ones. */
export interface PhonePanelComponents {
  Button: ComponentType<{
    type?: "button";
    variant?: "primary" | "outline" | "ghost" | "destructive";
    size?: "default" | "sm";
    disabled?: boolean;
    onClick?: () => void;
    "aria-label"?: string;
    children?: ReactNode;
  }>;
  Switch: ComponentType<{
    checked: boolean;
    onCheckedChange: (on: boolean) => void;
    "aria-labelledby"?: string;
    "aria-describedby"?: string;
  }>;
}

export interface PhonePanelProps {
  phone: PhoneControl;
  components: PhonePanelComponents;
  className?: string;
}

interface PartProps extends PhonePanelProps {
  state: PhoneState;
}

/** Connects a phone with a QR code, and shows the phones that are connected. */
export function PhonePanel({ phone, components, className }: PhonePanelProps) {
  const state = useSyncExternalStore(phone.subscribe, phone.get);
  useEffect(() => phone.open(), [phone]);
  const { status, step, error } = state;
  const part = { phone, components, state };

  const stepRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The button that led here is gone. Without this, the keyboard would have
    // to start again at the top of the app. But a step can also change by itself,
    // while the user is typing somewhere else, such as in an editor of VS Code.
    if (document.hasFocus() && document.activeElement === document.body) {
      stepRef.current?.focus();
    }
  }, [step.is]);

  return (
    <div
      data-testid="phone-panel"
      className={cn("@container flex flex-col gap-6 text-[13px] text-body", className)}
    >
      <div>
        <div
          ref={stepRef}
          tabIndex={-1}
          aria-live="polite"
          data-testid="phone-step"
          className="outline-none"
        >
          <Step {...part} />
        </div>
        {error !== null ? (
          <p role="alert" className="mt-2.5 text-xs text-danger">
            That did not work. {error}
          </p>
        ) : null}
      </div>
      {/* Without an answer this is only what was known before. */}
      <fieldset
        disabled={state.busy || state.silent}
        className={cn("contents", state.silent && "*:opacity-50")}
      >
        {status && status.phones.length > 0 ? <Phones {...part} phones={status.phones} /> : null}
        {status && (status.phones.length > 0 || (status.on && step.is === "start")) ? (
          <OnOff {...part} on={status.on} some={status.phones.length > 0} />
        ) : null}
      </fieldset>
    </div>
  );
}

function Step({ phone, components: { Button }, state }: PartProps) {
  const { status, step, silent, busy } = state;
  const newCode = (
    <Button type="button" variant="primary" disabled={busy} onClick={phone.connect}>
      New code
    </Button>
  );

  if (silent) {
    return (
      <Note
        icon={Unplug}
        title="RayuCode does not answer right now."
        text="This page tries again by itself."
      />
    );
  }
  if (!status && step.is === "start") {
    return (
      <div
        role="status"
        aria-label="Loading"
        className="h-[74px] animate-pulse rounded-xl border border-hairline bg-pane"
      />
    );
  }
  if (step.is === "asking") {
    return (
      <Question
        key={step.number}
        name={step.name}
        number={step.number}
        phone={phone}
        Button={Button}
        busy={busy}
      />
    );
  }
  if (status?.on && status.noNetwork) {
    return (
      <Note
        icon={WifiOff}
        title="This computer is not connected to a network."
        text="Connect it to your Wi-Fi. This page then goes on by itself."
      />
    );
  }
  if (status?.problem) {
    return (
      <Note
        icon={TriangleAlert}
        look="warn"
        title="Phones cannot connect right now."
        text={
          /\bport\b/i.test(status.problem)
            ? `${status.problem} Close that program, then try again. It can be an open window of “RayuCode for your phone”.`
            : status.problem
        }
      >
        <Button type="button" variant="outline" disabled={busy} onClick={phone.retry}>
          Try again
        </Button>
      </Note>
    );
  }
  switch (step.is) {
    case "making":
    case "scan":
      return (
        <Scene
          title={["Open RayuCode on your phone, tap “Connect a computer” and scan this."]}
          text="Your phone needs the same Wi-Fi as this computer. With Tailscale on both, it works from everywhere."
          picture={
            step.is === "scan" ? (
              // Always dark on light: cameras need that, also in a dark app.
              <Picture square className="bg-white">
                <QRCodeSVG
                  value={step.link}
                  marginSize={4}
                  title="QR code for your phone"
                  data-testid="phone-qr"
                  className="size-full"
                />
              </Picture>
            ) : (
              <Picture square className="bg-inset">
                <Loader2 className="size-7 animate-spin text-muted-ink" aria-label="One moment" />
              </Picture>
            )
          }
        >
          <Button type="button" variant="outline" disabled={busy} onClick={phone.cancel}>
            Cancel
          </Button>
        </Scene>
      );
    case "connected":
      return (
        <Scene
          title={["Your phone is connected.", "You can close this window."]}
          picture={
            <Picture className="bg-brand-soft">
              <Check
                className="size-14 text-brand-text @min-[520px]:size-20"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </Picture>
          }
        >
          <Button type="button" variant="outline" onClick={phone.done}>
            Done
          </Button>
        </Scene>
      );
    case "ended":
      return (
        <Note
          icon={Clock}
          title="The code has ended."
          text="Get a new one when your phone is ready. If your phone did not find this computer, use the same Wi-Fi on both, or Tailscale on both."
        >
          {newCode}
        </Note>
      );
    case "missed":
      return (
        <Note
          icon={Clock}
          title={`“${step.name}” did not connect.`}
          text="Nobody said yes in time, or the phone has left."
        >
          {newCode}
        </Note>
      );
    case "refused":
      return (
        <Note
          icon={Smartphone}
          title={`“${step.name}” was not let in.`}
          text="If it is your phone after all, scan a new code."
        >
          {newCode}
        </Note>
      );
    case "start": {
      const more = (status?.phones.length ?? 0) > 0;
      if (more && !status?.on) {
        return (
          <Note
            icon={Smartphone}
            title="Phones are turned off."
            text="No phone can connect until you turn this on again."
          >
            <Button
              type="button"
              variant="primary"
              disabled={busy}
              onClick={() => phone.turn(true)}
            >
              Turn on
            </Button>
          </Note>
        );
      }
      return (
        <Note
          icon={Smartphone}
          look="brand"
          title={more ? "Connect another phone" : "Connect your phone"}
          text="You need the RayuCode app on your phone."
        >
          <Button
            type="button"
            variant={more ? "outline" : "primary"}
            disabled={busy}
            onClick={phone.connect}
          >
            Connect a phone
          </Button>
        </Note>
      );
    }
  }
}

function Question({
  name,
  number,
  phone,
  Button,
  busy,
}: {
  name: string;
  number: string;
  phone: PhoneControl;
  Button: PhonePanelComponents["Button"];
  busy: boolean;
}) {
  const [readable, setReadable] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReadable(true), TOO_FAST_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Scene
      title={[`“${name}” wants to connect.`, "Does your phone show this number?"]}
      text="Another number, or none? Then it is not your phone."
      picture={
        <Picture className="bg-inset">
          <span
            role="img"
            aria-label={number.split("").join(" ")}
            className="pl-[0.08em] text-[52px] leading-none font-semibold tracking-[0.08em] text-ink tabular-nums"
          >
            {number}
          </span>
        </Picture>
      }
    >
      <Button
        type="button"
        variant="primary"
        disabled={busy}
        onClick={() => {
          if (readable) phone.letIn(number);
        }}
      >
        Yes, this is my phone
      </Button>
      <Button type="button" variant="outline" disabled={busy} onClick={phone.refuse}>
        No
      </Button>
    </Scene>
  );
}

const LOOKS = {
  plain: "bg-active text-muted-ink",
  brand: "bg-brand-soft text-brand-text",
  warn: "bg-warn-soft text-warn",
};

const CARD = "rounded-xl border border-hairline bg-pane";

/** A step with only words. */
function Note({
  icon: Icon,
  look = "plain",
  title,
  text,
  children,
}: {
  icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  look?: keyof typeof LOOKS;
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        CARD,
        "flex flex-col items-start gap-x-5 gap-y-3 p-4 @min-[440px]:flex-row @min-[440px]:items-center",
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3.5">
        <span
          className={cn("grid size-10 shrink-0 place-items-center rounded-[10px]", LOOKS[look])}
        >
          <Icon className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 className="font-medium wrap-anywhere text-ink">{title}</h2>
          <p className="mt-0.5 text-xs text-pretty text-muted-ink">{text}</p>
        </div>
      </div>
      {children}
    </div>
  );
}

/** A step with something to look at: the code, the number, the end. */
function Scene({
  title,
  text,
  picture,
  children,
}: {
  /** Each sentence has its own line. */
  title: readonly string[];
  text?: string;
  picture: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        CARD,
        "grid gap-5 p-5 @min-[520px]:grid-cols-[minmax(0,1fr)_auto] @min-[520px]:gap-x-8",
      )}
    >
      <div className="self-end">
        <h2 className="text-[17px] leading-snug font-medium tracking-[-0.01em] text-balance wrap-anywhere text-ink">
          {title.map((sentence) => (
            <span key={sentence} className="block">
              {sentence}
            </span>
          ))}
        </h2>
        {text ? <p className="mt-2.5 text-xs text-pretty text-muted-ink">{text}</p> : null}
      </div>
      <div className="@min-[520px]:col-start-2 @min-[520px]:row-span-2 @min-[520px]:row-start-1">
        {picture}
      </div>
      <div className="flex gap-2 self-start">{children}</div>
    </div>
  );
}

/**
 * All pictures have the same size, so that nothing jumps from step to step. In a
 * narrow sidebar only the code does: there the buttons have to stay in view.
 */
function Picture({
  square = false,
  className,
  children,
}: {
  square?: boolean;
  className: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "mx-auto grid w-full place-items-center overflow-hidden rounded-[14px] border border-premium @min-[520px]:size-[256px]",
        square ? "aspect-square max-w-[256px]" : "h-28",
        className,
      )}
    >
      {children}
    </div>
  );
}

function Phones({ phones, ...part }: PartProps & { phones: readonly PairedPhone[] }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className="mb-2.5 font-medium text-ink">
        Your phones
      </h2>
      <ul className={cn(CARD, "divide-y divide-hairline-soft")}>
        {phones.map((paired) => (
          <PhoneRow key={paired.key} paired={paired} {...part} />
        ))}
      </ul>
    </section>
  );
}

function PhoneRow({ paired, phone, components: { Button } }: PartProps & { paired: PairedPhone }) {
  const [removing, setRemoving] = useState(false);
  const { key, name, may, online, seen } = paired;
  return (
    <li data-testid="phone-row" className="flex flex-col gap-3 px-4 py-3.5">
      <div className="flex items-center gap-3">
        <Smartphone className="size-4 shrink-0 text-muted-ink" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-ink">{name}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-ink">
            {online ? (
              <>
                <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                Connected
              </>
            ) : seen ? (
              `Last seen ${timeAgo(seen)}`
            ) : (
              "Not connected"
            )}
          </div>
        </div>
        {removing ? null : (
          <div className="-mr-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Remove ${name}`}
              onClick={() => setRemoving(true)}
            >
              Remove
            </Button>
          </div>
        )}
      </div>
      {removing ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 pl-7">
          <p className="flex-1 basis-48 text-xs">
            Remove this phone? It needs a new code to come back.
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              aria-label={`Yes, remove ${name}`}
              onClick={() => phone.remove(key)}
            >
              Remove
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setRemoving(false)}>
              Keep
            </Button>
          </div>
        </div>
      ) : (
        <Rights name={name} may={may} onChoose={(next) => phone.allow(key, next)} />
      )}
    </li>
  );
}

function Rights({
  name,
  may,
  onChoose,
}: {
  name: string;
  may: string;
  onChoose: (may: string) => void;
}) {
  // Nobody chooses "only plans" here, but a phone can have it from before.
  const rights = PHONE_RIGHTS.filter((right) => right.may !== "plan" || may === "plan");
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pl-7">
      <div
        role="radiogroup"
        aria-label={`What ${name} may do`}
        className="flex flex-wrap items-center gap-1.5"
      >
        {rights.map((right) => (
          <button
            key={right.may}
            type="button"
            role="radio"
            aria-checked={right.may === may}
            onClick={() => {
              if (right.may !== may) onChoose(right.may);
            }}
            className={cn(
              "cursor-pointer rounded-full border px-2.5 py-0.5 text-[11.5px] transition-colors outline-none focus-visible:border-brand disabled:cursor-default",
              right.may === may
                ? "border-brand/50 bg-brand-soft text-brand-text"
                : "border-hairline text-muted-ink hover:bg-active hover:text-ink",
            )}
          >
            {right.label}
          </button>
        ))}
      </div>
      <span className="text-xs text-muted-ink">
        {rights.find((right) => right.may === may)?.about}
      </span>
    </div>
  );
}

function OnOff({
  on,
  some,
  phone,
  components: { Switch },
}: PartProps & { on: boolean; some: boolean }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-6 border-t border-hairline-soft pt-4">
      <div className="min-w-0">
        <h2 id={`${id}-name`} className="font-medium text-ink">
          Let phones connect
        </h2>
        <p id={`${id}-about`} className="mt-0.5 text-xs text-muted-ink">
          {on
            ? `Turn this off to keep all phones out.${some ? " They stay in the list." : ""}`
            : "This is off."}
        </p>
      </div>
      <Switch
        checked={on}
        onCheckedChange={phone.turn}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-about`}
      />
    </div>
  );
}
