import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
const NUM = 3;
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
        "$tagName$": "diag-listen-number",
        "$members$": {
            "value": [1]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=diag-listen-number.js.map