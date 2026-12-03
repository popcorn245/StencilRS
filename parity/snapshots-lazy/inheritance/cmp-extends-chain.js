import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent, getElement as __stencil_getElement } from "@stencil/core/runtime/client/standalone";
import { h } from "@stencil/core/runtime/client/standalone";
import { ChainMiddle } from './bases/chain-middle';
export const CmpExtendsChain = class extends ChainMiddle {
    constructor(hostRef) {
        super(...arguments);
        if (new.target === CmpExtendsChain)
            __stencil_registerInstance(this, hostRef);
        this.baseClicked = __stencil_createEvent(this, "baseClicked", 7);
    }
    top = 'top';
    render() {
        return h("div", { key: '0', class: { open: this.open } },
            this.top,
            " ",
            this.middle,
            " ",
            this.greeting);
    }
    get el() { return __stencil_getElement(this); }
    static get watchers() { return {
        "greeting": [{
                "greetingChanged": 0
            }]
    }; }
};
//# sourceMappingURL=cmp-extends-chain.js.map