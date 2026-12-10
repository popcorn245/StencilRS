import { transformTag as __stencil_transformTag, defineCustomElement as __stencil_defineCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
const ReservedSn = class extends HTMLElement {
    constructor(registerHost) {
        super();
        if (registerHost !== false) {
            this.__registerHost();
        }
    }
    sSn;
    render() {
        return h("div", { key: '0' }, this.sSn);
    }
};
__stencil_defineCustomElement(ReservedSn, [512, "reserved-sn", {
        "sSn": [1, "s-sn"]
    }]);
//# sourceMappingURL=s-sn.js.map