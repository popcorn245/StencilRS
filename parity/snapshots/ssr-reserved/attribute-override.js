import { transformTag as __stencil_transformTag, defineCustomElement as __stencil_defineCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
const ReservedOverride = class extends HTMLElement {
    constructor(registerHost) {
        super();
        if (registerHost !== false) {
            this.__registerHost();
        }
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
};
__stencil_defineCustomElement(ReservedOverride, [512, "reserved-override", {
        "sId": [1, "start-id"],
        "variant": [1, "s-mode"],
        "cId": [1, "c-id"],
        "sMode": [1, "s-mode"]
    }]);
//# sourceMappingURL=attribute-override.js.map