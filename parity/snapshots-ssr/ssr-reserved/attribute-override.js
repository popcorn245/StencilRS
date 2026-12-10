import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
// An explicit attribute that does not collide, and a collision spelled with `attribute`.
export class ReservedOverride {
    constructor(hostRef) {
        if (new.target === ReservedOverride)
            __stencil_registerInstance(this, hostRef);
    }
    sId;
    variant;
    cId;
    sMode;
    render() {
        return h("div", { key: '0' },
            this.sId,
            this.variant,
            this.cId,
            this.sMode);
    }
    static get cmpMeta() { return {
        "$flags$": 512,
        "$tagName$": "reserved-override",
        "$members$": {
            "sId": [1, "start-id"],
            "variant": [1, "s-mode"],
            "cId": [1, "c-id"],
            "sMode": [1, "s-mode"]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=attribute-override.js.map