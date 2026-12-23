import { Component, Prop, h } from '@stencil/core';
import { Page } from '@popcorn245/stencilrs/page';

import { avatar, icons, thumb } from '../screens/_shared/util.js';

// screens/feed, prerendered (the posts are data of the build), with form controls and navigation below it: about 40 Ionic tags.
@Page({ route: '/feed', resumeData: false })
@Component({ tag: 'feed-page', encapsulation: { type: 'scoped' } })
export class FeedPage {
  @Prop() data: any;

  static load() {
    const topics = ['Rust', 'Stencil', 'Ionic', 'Vite', 'Web components', 'Shadow DOM', 'Signals', 'Hydration'];
    return {
      posts: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, title: `${topics[i % topics.length]} post #${i}`, avatar: avatar(i + 1), thumb: thumb(i + 1) })),
      star: icons.star,
    };
  }

  render() {
    const { posts, star } = this.data;
    return (
      <ion-app>
        <ion-header>
          <ion-toolbar>
            <ion-buttons slot="start">
              <ion-back-button default-href="/one"></ion-back-button>
            </ion-buttons>
            <ion-title>Feed</ion-title>
          </ion-toolbar>
          <ion-toolbar>
            <ion-searchbar placeholder="Filter posts"></ion-searchbar>
          </ion-toolbar>
        </ion-header>
        <ion-content>
          <ion-refresher slot="fixed">
            <ion-refresher-content></ion-refresher-content>
          </ion-refresher>
          <ion-segment value="all">
            <ion-segment-button value="all">
              <ion-label>All</ion-label>
            </ion-segment-button>
            <ion-segment-button value="new">
              <ion-label>New</ion-label>
            </ion-segment-button>
          </ion-segment>
          <ion-list>
            <ion-list-header>
              <ion-label>Posts</ion-label>
            </ion-list-header>
            <ion-reorder-group>
              {posts.map((p: any) => (
                <ion-item-sliding key={p.id}>
                  <ion-item>
                    <ion-avatar slot="start">
                      <img src={p.avatar} alt="" />
                    </ion-avatar>
                    <ion-label>
                      <h3>{p.title}</h3>
                      <p>Posted a short while ago, with some wrapping text to check clipping.</p>
                    </ion-label>
                    <ion-thumbnail slot="end">
                      <img src={p.thumb} alt="" />
                    </ion-thumbnail>
                    <ion-reorder slot="end"></ion-reorder>
                  </ion-item>
                  <ion-item-options side="end">
                    <ion-item-option color="medium">Archive</ion-item-option>
                    <ion-item-option color="danger">Delete</ion-item-option>
                  </ion-item-options>
                </ion-item-sliding>
              ))}
            </ion-reorder-group>
            <ion-item>
              <ion-avatar slot="start">
                <ion-skeleton-text></ion-skeleton-text>
              </ion-avatar>
              <ion-label>
                <ion-skeleton-text style={{ width: '60%' }}></ion-skeleton-text>
              </ion-label>
            </ion-item>
          </ion-list>
          <ion-card>
            <ion-card-header>
              <ion-card-subtitle>Kitchen sink</ion-card-subtitle>
              <ion-card-title>Controls</ion-card-title>
            </ion-card-header>
            <ion-card-content>
              <ion-chip>
                <ion-icon src={star}></ion-icon>
                <ion-label>Starred</ion-label>
              </ion-chip>
              <ion-badge>12</ion-badge>
              <ion-note>Updated today</ion-note>
              <ion-progress-bar value={0.6}></ion-progress-bar>
              <ion-spinner name="dots"></ion-spinner>
            </ion-card-content>
          </ion-card>
          <ion-list inset={true}>
            <ion-item>
              <ion-input label="Name" placeholder="Your name"></ion-input>
            </ion-item>
            <ion-item>
              <ion-textarea label="Note"></ion-textarea>
            </ion-item>
            <ion-item>
              <ion-toggle checked={true}>Notifications</ion-toggle>
            </ion-item>
            <ion-item>
              <ion-checkbox>Subscribe</ion-checkbox>
            </ion-item>
            <ion-item>
              <ion-range aria-label="Volume" value={40}></ion-range>
            </ion-item>
            <ion-radio-group value="a">
              <ion-item>
                <ion-radio value="a">Daily</ion-radio>
              </ion-item>
              <ion-item>
                <ion-radio value="b">Weekly</ion-radio>
              </ion-item>
            </ion-radio-group>
          </ion-list>
          <ion-infinite-scroll threshold="100px">
            <ion-infinite-scroll-content loading-text="Loading more..."></ion-infinite-scroll-content>
          </ion-infinite-scroll>
        </ion-content>
        <ion-footer>
          <ion-tab-bar>
            <ion-tab-button tab="feed">
              <ion-label>Feed</ion-label>
            </ion-tab-button>
            <ion-tab-button tab="saved">
              <ion-label>Saved</ion-label>
            </ion-tab-button>
          </ion-tab-bar>
        </ion-footer>
      </ion-app>
    );
  }
}
