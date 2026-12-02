import { proxyCustomElement as __stencil_proxyCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
const NUM = 3;
export const Diag = class extends HTMLElement {
    constructor(registerHost) {
        super();
        if (registerHost !== false) {
            this.__registerHost();
        }
    }
    value;
    onValue() { }
    render() {
        return h("div", { key: '0' });
    }
};
__stencil_proxyCustomElement(Diag, [512, "diag-listen-number", {
        "value": [1]
    }]);
//# sourceMappingURL=diag-listen-number.js.map