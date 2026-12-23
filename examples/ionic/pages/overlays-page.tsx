import { Component, h } from '@stencil/core';
import { Page } from '@popcorn245/stencilrs/page';

import { alertController } from '../migrated/src/utils/overlays';

// screens/overlays' sheet modal, plus an ion-select (its popover is built on click) and an alert from alertController: tags that no markup of the page names.
@Page({ route: '/overlays' })
@Component({ tag: 'overlays-page', encapsulation: { type: 'scoped' } })
export class OverlaysPage {
  // Keeps the page from waiting to resume: a resumable page is woken by a click only when the nearest component around the button is the page itself, and here
  // it is ion-content, so the click would never reach the handler. A load hook hydrates the page on load. Remove it when the runtime finds the owner.
  componentDidLoad() {}

  async openAlert() {
    const alert = await alertController.create({ header: 'Heads up', message: 'From alertController.', buttons: ['OK'] });
    await alert.present();
  }

  render() {
    return (
      <ion-app>
        <ion-header>
          <ion-toolbar>
            <ion-title>Overlays</ion-title>
          </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding">
          <ion-list>
            <ion-item>
              <ion-select label="Folder" interface="popover" value="inbox">
                <ion-select-option value="inbox">Inbox</ion-select-option>
                <ion-select-option value="starred">Starred</ion-select-option>
                <ion-select-option value="archive">Archive</ion-select-option>
              </ion-select>
            </ion-item>
          </ion-list>
          <ion-button id="open-sheet" expand="block">
            Open sheet modal
          </ion-button>
          <ion-button id="open-alert" expand="block" color="danger" fill="outline" onClick={() => this.openAlert()}>
            Alert from the controller
          </ion-button>
          <ion-card>
            <ion-card-header>
              <ion-card-subtitle>Message</ion-card-subtitle>
              <ion-card-title>Quarterly report</ion-card-title>
            </ion-card-header>
            <ion-card-content>The numbers are in.</ion-card-content>
          </ion-card>
          <ion-modal trigger="open-sheet" initial-breakpoint={0.5} breakpoints={[0, 0.25, 0.5, 0.75, 1]}>
            <ion-content class="ion-padding">
              <h3>Sheet content</h3>
              <p>Drag the handle to resize.</p>
            </ion-content>
          </ion-modal>
        </ion-content>
      </ion-app>
    );
  }
}
