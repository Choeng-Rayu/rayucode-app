import { PHONE_INTRO, PhonePanel } from "@rayu-dev/rayucode-message-ui"

import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"

import { phoneControl } from "../api/phone-control"

const COMPONENTS = { Button, Switch }

/** Settings → Phone. Only there with an engine that has `phone_v1`. */
export function PhoneSettings() {
  return (
    <section data-testid="settings-panel-phone" aria-labelledby="sp-h-phone">
      <h1
        id="sp-h-phone"
        className="mb-1.5 text-2xl font-medium tracking-[-0.025em] text-ink"
      >
        Phone
      </h1>
      <p className="mb-8 text-[13px] leading-[1.45] text-muted-ink">
        {PHONE_INTRO}
      </p>
      <PhonePanel phone={phoneControl} components={COMPONENTS} />
    </section>
  )
}
