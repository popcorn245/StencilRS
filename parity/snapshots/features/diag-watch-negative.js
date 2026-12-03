import { transformTag as __stencil_transformTag, defineCustomElement as __stencil_defineCustomElement, HTMLElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
const NEG = -1;
const Diag = class extends HTMLElement {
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
__stencil_defineCustomElement(Diag, [512, "diag-watch-negative", {
        "value": [1]
    }]);
//# sourceMappingURL=diag-watch-negative.js.map