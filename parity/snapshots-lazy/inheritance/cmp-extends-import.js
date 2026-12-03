import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent, getElement as __stencil_getElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
import { BaseProps } from './bases/base-props';
export const CmpExtendsImport = class extends BaseProps {
    constructor(hostRef) {
        super(...arguments);
        if (new.target === CmpExtendsImport)
            __stencil_registerInstance(this, hostRef);
        this.baseClicked = __stencil_createEvent(this, "baseClicked", 7);
    }
    name = 'World';
    render() {
        return (h("button", { key: '0', disabled: this.disabled },
            this.label(),
            " ",
            this.name));
    }
    get el() { return __stencil_getElement(this); }
    static get watchers() { return {
        "greeting": [{
                "greetingChanged": 0
            }]
    }; }
};
//# sourceMappingURL=cmp-extends-import.js.map