import { PHONE_INTRO, PhonePanel } from "@rayu-dev/rayucode-message-ui";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { phoneControl } from "@/lib/phone-control";

const COMPONENTS = { Button, Switch };

/** Settings → Phone. Only there with an engine that has `phone_v1`. */
export function PhoneSection() {
  return (
    <section
      data-testid="settings-section-phone"
      aria-labelledby="settings-h-phone"
      className="flex flex-col gap-6"
    >
      <div>
        <h1
          id="settings-h-phone"
          className="m-0 text-xl font-semibold tracking-[-0.02em] text-ink"
        >
          Phone
        </h1>
        <p className="mt-1 text-xs text-muted-ink">{PHONE_INTRO}</p>
      </div>
      <PhonePanel phone={phoneControl} components={COMPONENTS} />
    </section>
  );
}
