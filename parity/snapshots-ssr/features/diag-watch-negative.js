import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
const NEG = -1;
export class Diag {
    constructor(hostRef) {
        if (new.target === Diag)
            __stencil_registerInstance(this, hostRef);
    }
    value;
    onValue() { }
    render() {
        return h("div", { key: '0' });
    }
    static get cmpMeta() { return {
        "$flags$": 512,
        "$tagName$": "diag-watch-negative",
        "$members$": {
            "value": [1]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=diag-watch-negative.js.map