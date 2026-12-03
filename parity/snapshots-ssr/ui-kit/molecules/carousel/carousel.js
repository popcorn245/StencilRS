import { registerInstance as __stencil_registerInstance, getElement as __stencil_getElement } from "@stencil/core/runtime/server";
import { h } from "@stencil/core/runtime/server";
export class PopCarousel {
    constructor(hostRef) {
        if (new.target === PopCarousel)
            __stencil_registerInstance(this, hostRef);
    }
    get el() { return __stencil_getElement(this); }
    isGalleryView = false;
    currentSlide = 0;
    carouselElement;
    viewportElement;
    componentDidLoad() {
        // Find the carousel *inside* this component's slot
        this.carouselElement = this.el.querySelector('.carousel');
        if (!this.carouselElement) {
            console.error('[pop-carousel] No element with class ".carousel" found in slot.');
            return;
        }
        this.viewportElement = this.carouselElement.querySelector('.carousel__viewport');
        if (!this.viewportElement) {
            console.error('[pop-carousel] No element with class ".carousel__viewport" found.');
            return;
        }
        // Add a marker class to tell CSS that JS is available/active
        // This will be used to disable the CSS-only animations
        this.carouselElement.classList.add('js-enabled');
    }
    /**
     * Switches the carousel to gallery view (grid).
     */
    async viewGallery() {
        if (!this.carouselElement)
            return;
        this.isGalleryView = true;
        this.carouselElement.classList.add('gallery-mode');
    }
    /**
     * Scrolls to a specific slide by index.
     */
    async slideTo(index) {
        if (!this.viewportElement)
            return;
        const slideWidth = this.viewportElement.offsetWidth;
        const totalWidth = this.viewportElement.scrollWidth;
        const maxIndex = Math.floor(totalWidth / slideWidth) - 1;
        if (index < 0)
            index = 0;
        if (index > maxIndex)
            index = maxIndex;
        const nextScroll = index * slideWidth;
        this.viewportElement.scrollTo({
            left: nextScroll,
            behavior: 'smooth',
        });
        this.currentSlide = index;
        // Disable gallery view when sliding
        this.isGalleryView = false;
        this.carouselElement.classList.remove('gallery-mode');
    }
    /**
     * Scrolls the carousel to the next slide.
     */
    async next() {
        if (!this.viewportElement)
            return;
        const slideWidth = this.viewportElement.offsetWidth;
        const currentScroll = this.viewportElement.scrollLeft;
        const totalWidth = this.viewportElement.scrollWidth;
        let nextScroll = currentScroll + slideWidth;
        let nextIndex = this.currentSlide + 1;
        // Loop back to start if at end (allowing for small pixel rounding errors)
        if (nextScroll >= totalWidth - 10) {
            nextScroll = 0;
            nextIndex = 0;
        }
        this.viewportElement.scrollTo({
            left: nextScroll,
            behavior: 'smooth',
        });
        this.currentSlide = nextIndex;
    }
    /**
     * Scrolls the carousel to the previous slide.
     */
    async prev() {
        if (!this.viewportElement)
            return;
        const slideWidth = this.viewportElement.offsetWidth;
        const currentScroll = this.viewportElement.scrollLeft;
        const totalWidth = this.viewportElement.scrollWidth;
        const maxIndex = Math.floor(totalWidth / slideWidth) - 1;
        let nextScroll = currentScroll - slideWidth;
        let nextIndex = this.currentSlide - 1;
        if (nextScroll < 0) {
            // Loop to end
            nextScroll = totalWidth - slideWidth;
            nextIndex = maxIndex;
        }
        this.viewportElement.scrollTo({
            left: nextScroll,
            behavior: 'smooth',
        });
        this.currentSlide = nextIndex;
    }
    render() {
        // Render the slotted content
        return h("slot", { key: '0' });
    }
    static get cmpMeta() { return {
        "$flags$": 772,
        "$tagName$": "pop-carousel",
        "$members$": {
            "isGalleryView": [32],
            "currentSlide": [32],
            "viewGallery": [64],
            "slideTo": [64],
            "next": [64],
            "prev": [64]
        },
        "$listeners$": undefined,
        "$lazyBundleId$": "-",
        "$attrsToReflect$": []
    }; }
}
//# sourceMappingURL=carousel.js.map