import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
export class ReservedEnd {
    constructor(hostRef) {
        if (new.target === ReservedEnd)
            __stencil_registerInstance(this, hostRef);
    }
    sEnd;
    render() {
        return h("div", { key: '0' }, String(this.sEnd));
    }
    static get cmpMeta() { return {
        "$flags$": 512,
        "$tagName$": "reserved-end",
        "$members$": {
            "sEnd": [4, "s-end"]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=s-end.js.map