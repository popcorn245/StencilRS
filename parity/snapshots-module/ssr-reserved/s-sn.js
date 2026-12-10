import { proxyCustomElement as __stencil_proxyCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
export const ReservedSn = class extends HTMLElement {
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
__stencil_proxyCustomElement(ReservedSn, [512, "reserved-sn", {
        "sSn": [1, "s-sn"]
    }]);
//# sourceMappingURL=s-sn.js.map