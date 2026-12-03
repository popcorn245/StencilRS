import { registerInstance as __stencil_registerInstance } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
/** `<label for>` and `aria-labelledby` pointing at the host reach the inner input. */
export class ReferenceTarget {
    constructor(hostRef) {
        if (new.target === ReferenceTarget)
            __stencil_registerInstance(this, hostRef);
    }
    render() {
        return h("input", { key: '0', id: "inner" });
    }
    static get delegatesFocus() { return true; }
    static get referenceTarget() { return "inner"; }
    static get cmpMeta() { return {
        "$flags$": 17,
        "$tagName$": "reference-target",
        "$members$": undefined,
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": [],
        "$referenceTarget$": "inner"
    }; }
}
//# sourceMappingURL=reference-target.js.map