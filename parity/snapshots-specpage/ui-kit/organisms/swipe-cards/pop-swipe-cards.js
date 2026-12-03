import { registerInstance as __stencil_registerInstance, createEvent as __stencil_createEvent, getElement as __stencil_getElement } from "@stencil/core/testing";
import { Host, h } from "@stencil/core/testing";
export const PopSwipeCards = class {
    constructor(hostRef) {
        if (new.target === PopSwipeCards)
            __stencil_registerInstance(this, hostRef);
        this.popSwipeYes = __stencil_createEvent(this, "popSwipeYes", 7);
        this.popSwipeNo = __stencil_createEvent(this, "popSwipeNo", 7);
    }
    get el() { return __stencil_getElement(this); }
    /** Tracks which card is currently at the top of the stack. */
    activeIndex = 0;
    /** When true, hides the built-in Yes/No control buttons. */
    hideControls = false;
    /** Tracks the X-axis pixel delta during an active drag. */
    currentX = 0;
    /** Tracks the Y-axis pixel delta for slight tilt/organic feel. */
    currentY = 0;
    /** Disables CSS transitions during an active drag. */
    isDragging = false;
    /** Prevents race conditions during transitions. */
    isAnimating = false;
    /** Fired when a card is swiped right or the "Yes" button is clicked. */
    popSwipeYes;
    /** Fired when a card is swiped left or the "No" button is clicked. */
    popSwipeNo;
    startX = 0;
    startY = 0;
    threshold = 100;
    cards = [];
    deckContainerRef;
    componentDidLoad() {
        this.initDeck();
    }
    /**
     * Parses the slotted article tags, applies necessary z-index to stack them,
     * and resets the activeIndex.
     */
    async init() {
        this.initDeck();
    }
    /**
     * Programmatically triggers a "Yes" (right) swipe on the currently active card.
     */
    async swipeYes() {
        if (this.activeIndex >= this.cards.length || this.isAnimating)
            return;
        this.completeSwipe('yes');
    }
    /**
     * Programmatically triggers a "No" (left) swipe on the currently active card.
     */
    async swipeNo() {
        if (this.activeIndex >= this.cards.length || this.isAnimating)
            return;
        this.completeSwipe('no');
    }
    /**
     * Resets the deck to the initial state.
     */
    async reset() {
        this.initDeck();
    }
    initDeck() {
        const slot = this.el.shadowRoot?.querySelector('slot');
        if (!slot)
            return;
        const assignedElements = slot.assignedElements({ flatten: true });
        this.cards = assignedElements.filter(el => el.tagName.toLowerCase() === 'article');
        this.cards.forEach((card, index) => {
            // Reset all inline styles that may have been set during swipe animations
            card.style.transform = '';
            card.style.opacity = '';
            card.style.pointerEvents = '';
            card.style.transition = '';
            card.style.margin = '0';
            card.style.zIndex = `${this.cards.length - index}`;
            card.classList.remove('top-card', 'swiped-yes', 'swiped-no');
        });
        this.activeIndex = 0;
        this.updateTopCard();
    }
    updateTopCard() {
        this.cards.forEach((card, index) => {
            const stackDepth = index - this.activeIndex;
            // Cards that have already been swiped — leave their fly-off styles intact
            if (stackDepth < 0) {
                card.classList.remove('top-card');
                return;
            }
            if (stackDepth === 0) {
                card.classList.add('top-card');
                card.style.transition = '';
                card.style.transform = '';
                card.style.opacity = '1';
            }
            else {
                card.classList.remove('top-card');
                // Visual stack offset: slight scale down and shift down
                const offset = Math.min(stackDepth, 3);
                const scale = 1 - (offset * 0.04);
                const translateY = offset * 12;
                card.style.transition = 'transform 0.5s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.5s ease-out';
                card.style.transform = `scale(${scale}) translateY(${translateY}px)`;
                card.style.opacity = '1';
            }
        });
    }
    handleDown(ev) {
        if (this.activeIndex >= this.cards.length || this.isAnimating)
            return;
        this.isDragging = true;
        this.startX = ev.clientX;
        this.startY = ev.clientY;
        const topCard = this.cards[this.activeIndex];
        if (topCard) {
            topCard.style.transition = 'none'; // Disable transition for 1:1 dragging
        }
        // Capture on the container so pointermove fires reliably even when the
        // pointer moves outside the element bounds
        this.deckContainerRef?.setPointerCapture(ev.pointerId);
    }
    handleMove(ev) {
        if (!this.isDragging)
            return;
        this.currentX = ev.clientX - this.startX;
        this.currentY = ev.clientY - this.startY;
        const topCard = this.cards[this.activeIndex];
        if (topCard) {
            const rotation = this.currentX / 10; // Simple ratio for tilt
            topCard.style.transform = `translate3d(${this.currentX}px, ${this.currentY}px, 0) rotate(${rotation}deg)`;
        }
    }
    handleUp(_ev) {
        if (!this.isDragging)
            return;
        this.isDragging = false;
        if (Math.abs(this.currentX) > this.threshold) {
            this.completeSwipe(this.currentX > 0 ? 'yes' : 'no');
        }
        else {
            this.snapBack();
        }
        this.currentX = 0;
        this.currentY = 0;
    }
    snapBack() {
        this.isAnimating = true;
        const topCard = this.cards[this.activeIndex];
        if (topCard) {
            // Re-enable transition for the snap-back animation
            topCard.style.transition = 'transform 0.4s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.4s ease-out';
            topCard.style.transform = '';
        }
        setTimeout(() => {
            this.isAnimating = false;
        }, 400);
    }
    completeSwipe(direction) {
        const index = this.activeIndex;
        const card = this.cards[index];
        if (!card)
            return;
        const endY = this.currentY || 0;
        const xOffset = direction === 'yes' ? window.innerWidth * 1.5 : -window.innerWidth * 1.5;
        const rotation = direction === 'yes' ? 30 : -30;
        card.classList.add(direction === 'yes' ? 'swiped-yes' : 'swiped-no');
        // Enable transitions, force a reflow to arm them, then set the end state
        card.style.transition = 'transform 0.5s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.5s ease-out';
        void card.offsetWidth;
        card.style.transform = `translate3d(${xOffset}px, ${endY}px, 0) rotate(${rotation}deg)`;
        card.style.opacity = '0';
        card.style.pointerEvents = 'none';
        if (direction === 'yes') {
            this.popSwipeYes.emit({ element: card, index });
        }
        else {
            this.popSwipeNo.emit({ element: card, index });
        }
        this.isAnimating = true;
        // 510ms: just past the 0.5s fly-off transition to avoid a z-index flash
        setTimeout(() => {
            this.activeIndex++;
            this.updateTopCard();
            this.isAnimating = false;
        }, 510);
    }
    render() {
        return (h(Host, { key: '0' },
            h("div", { key: '1', class: "deck-container", ref: el => (this.deckContainerRef = el), onPointerDown: (e) => this.handleDown(e), onPointerMove: (e) => this.handleMove(e), onPointerUp: (e) => this.handleUp(e), onPointerCancel: (e) => this.handleUp(e) },
                h("slot", { key: '2', onSlotchange: () => this.initDeck() })),
            !this.hideControls && (h("div", { key: '3', class: "controls", part: "controls" },
                h("button", { key: '4', class: "control-btn no-btn", onClick: () => this.swipeNo(), "aria-label": "Swipe left (No)" },
                    h("svg", { key: '5', width: "24", height: "24", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" },
                        h("path", { key: '6', d: "M18 6 6 18" }),
                        h("path", { key: '7', d: "m6 6 12 12" }))),
                h("button", { key: '8', class: "control-btn yes-btn", onClick: () => this.swipeYes(), "aria-label": "Swipe right (Yes)" },
                    h("svg", { key: '9', width: "24", height: "24", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round" },
                        h("path", { key: 'a', d: "M20 6 9 17l-5-5" })))))));
    }
    static get COMPILER_META() { return {
        "attachInternalsMemberName": null,
        "attachInternalsCustomStates": [],
        "formAssociated": false,
        "tagName": "pop-swipe-cards",
        "componentClassName": "PopSwipeCards",
        "elementRef": "el",
        "encapsulation": "shadow",
        "shadowDelegatesFocus": false,
        "shadowClonable": false,
        "shadowSerializable": false,
        "shadowMode": "open",
        "slotAssignment": null,
        "shadowReferenceTarget": null,
        "patches": null,
        "properties": [{
                "name": "hideControls",
                "type": "boolean",
                "attribute": "hide-controls",
                "reflect": false,
                "mutable": false,
                "required": false,
                "optional": false,
                "defaultValue": "false",
                "complexType": {
                    "original": "boolean",
                    "resolved": "boolean",
                    "references": {}
                },
                "docs": {
                    "tags": [],
                    "text": "When true, hides the built-in Yes/No control buttons."
                },
                "internal": false,
                "getter": false,
                "setter": false
            }],
        "virtualProperties": [],
        "states": [{
                "name": "activeIndex"
            }],
        "methods": [{
                "name": "init",
                "docs": {
                    "text": "Parses the slotted article tags, applies necessary z-index to stack them,\nand resets the activeIndex.",
                    "tags": []
                },
                "complexType": {
                    "signature": "() => Promise<void>",
                    "parameters": [],
                    "references": {
                        "Promise": {
                            "location": "global",
                            "id": "global::Promise"
                        }
                    },
                    "return": "Promise<void>"
                },
                "internal": false
            }, {
                "name": "swipeYes",
                "docs": {
                    "text": "Programmatically triggers a \"Yes\" (right) swipe on the currently active card.",
                    "tags": []
                },
                "complexType": {
                    "signature": "() => Promise<void>",
                    "parameters": [],
                    "references": {
                        "Promise": {
                            "location": "global",
                            "id": "global::Promise"
                        }
                    },
                    "return": "Promise<void>"
                },
                "internal": false
            }, {
                "name": "swipeNo",
                "docs": {
                    "text": "Programmatically triggers a \"No\" (left) swipe on the currently active card.",
                    "tags": []
                },
                "complexType": {
                    "signature": "() => Promise<void>",
                    "parameters": [],
                    "references": {
                        "Promise": {
                            "location": "global",
                            "id": "global::Promise"
                        }
                    },
                    "return": "Promise<void>"
                },
                "internal": false
            }, {
                "name": "reset",
                "docs": {
                    "text": "Resets the deck to the initial state.",
                    "tags": []
                },
                "complexType": {
                    "signature": "() => Promise<void>",
                    "parameters": [],
                    "references": {
                        "Promise": {
                            "location": "global",
                            "id": "global::Promise"
                        }
                    },
                    "return": "Promise<void>"
                },
                "internal": false
            }],
        "listeners": [],
        "events": [{
                "name": "popSwipeYes",
                "method": "popSwipeYes",
                "bubbles": true,
                "cancelable": true,
                "composed": true,
                "docs": {
                    "tags": [],
                    "text": "Fired when a card is swiped right or the \"Yes\" button is clicked."
                },
                "complexType": {
                    "original": "{ element: HTMLElement; index: number }",
                    "resolved": "{ element: HTMLElement; index: number; }",
                    "references": {
                        "HTMLElement": {
                            "location": "global",
                            "id": "global::HTMLElement"
                        }
                    }
                },
                "internal": false
            }, {
                "name": "popSwipeNo",
                "method": "popSwipeNo",
                "bubbles": true,
                "cancelable": true,
                "composed": true,
                "docs": {
                    "tags": [],
                    "text": "Fired when a card is swiped left or the \"No\" button is clicked."
                },
                "complexType": {
                    "original": "{ element: HTMLElement; index: number }",
                    "resolved": "{ element: HTMLElement; index: number; }",
                    "references": {
                        "HTMLElement": {
                            "location": "global",
                            "id": "global::HTMLElement"
                        }
                    }
                },
                "internal": false
            }],
        "watchers": [],
        "doesExtend": false,
        "styles": [{
                "modeName": "$",
                "styleId": "POP-SWIPE-CARDS",
                "styleStr": null,
                "styleIdentifier": null,
                "externalStyles": [{
                        "absolutePath": "./ui-kit/organisms/swipe-cards/pop-swipe-cards.css",
                        "relativePath": "pop-swipe-cards.css",
                        "originalComponentPath": "pop-swipe-cards.css"
                    }]
            }],
        "globalStyles": [],
        "internal": false,
        "sourceMapPath": null,
        "serializers": [],
        "deserializers": [],
        "hasAttributeChangedCallbackFn": false,
        "hasComponentWillLoadFn": false,
        "hasComponentDidLoadFn": true,
        "hasComponentShouldUpdateFn": false,
        "hasComponentWillUpdateFn": false,
        "hasComponentDidUpdateFn": false,
        "hasComponentWillRenderFn": false,
        "hasComponentDidRenderFn": false,
        "hasConnectedCallbackFn": false,
        "hasDeserializer": false,
        "hasDisconnectedCallbackFn": false,
        "hasEvent": true,
        "hasLifecycle": true,
        "hasListener": false,
        "hasListenerTarget": false,
        "hasListenerTargetWindow": false,
        "hasListenerTargetDocument": false,
        "hasListenerTargetBody": false,
        "hasMember": true,
        "hasMethod": true,
        "hasMode": false,
        "hasModernPropertyDecls": true,
        "hasAttribute": true,
        "hasProp": true,
        "hasPropNumber": false,
        "hasPropBoolean": true,
        "hasPropString": false,
        "hasPropMutable": false,
        "hasReflect": false,
        "hasRenderFn": true,
        "hasSerializer": false,
        "hasSlot": true,
        "hasState": true,
        "hasStyle": true,
        "hasVdomAttribute": true,
        "hasVdomXlink": false,
        "hasVdomClass": true,
        "hasVdomFunctional": false,
        "hasVdomKey": true,
        "hasVdomListener": true,
        "hasVdomPropOrAttr": true,
        "hasVdomPropOrAttrPrefix": false,
        "hasVdomRef": true,
        "hasVdomRender": true,
        "hasVdomStyle": false,
        "hasVdomText": true,
        "hasSignalsImport": false,
        "hasWatchCallback": false,
        "isPlain": false,
        "isCssOnly": false,
        "htmlAttrNames": ["key", "class", "ref", "onPointerDown", "onPointerMove", "onPointerUp", "onPointerCancel", "onSlotchange", "part", "onClick", "aria-label", "width", "height", "viewBox", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "d"],
        "htmlTagNames": ["div", "slot", "button", "svg", "path"],
        "htmlParts": ["controls"],
        "htmlSlots": [""],
        "isUpdateable": true,
        "dependents": [],
        "directDependents": [],
        "directDependencies": [],
        "hasPatchAll": false,
        "hasPatchChildren": false,
        "hasPatchClone": false,
        "hasPatchInsert": false
    }; }
};
//# sourceMappingURL=pop-swipe-cards.js.map