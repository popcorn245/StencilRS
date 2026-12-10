import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
export class ReservedId {
    constructor(hostRef) {
        if (new.target === ReservedId)
            __stencil_registerInstance(this, hostRef);
    }
    sId;
    render() {
        return h("div", { key: '0' }, this.sId);
    }
    static get cmpMeta() { return {
        "$flags$": 512,
        "$tagName$": "reserved-id",
        "$members$": {
            "sId": [1, "s-id"]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=s-id.js.map