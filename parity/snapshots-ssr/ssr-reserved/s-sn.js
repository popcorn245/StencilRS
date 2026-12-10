import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
export class ReservedSn {
    constructor(hostRef) {
        if (new.target === ReservedSn)
            __stencil_registerInstance(this, hostRef);
    }
    sSn;
    render() {
        return h("div", { key: '0' }, this.sSn);
    }
    static get cmpMeta() { return {
        "$flags$": 512,
        "$tagName$": "reserved-sn",
        "$members$": {
            "sSn": [1, "s-sn"]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=s-sn.js.map