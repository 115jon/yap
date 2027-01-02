# Changelog

## [0.18.2](https://github.com/115jon/yap/compare/qt-android-v0.18.1...qt-android-v0.18.2) (2027-01-02)


### Bug Fixes

* **native:** 🐛 a refused call no longer hides an incoming one ([#684](https://github.com/115jon/yap/issues/684)) ([48527e0](https://github.com/115jon/yap/commit/48527e01dd614e522dae89e3e7dc2eb9f6d86376))
* **native:** 🐛 a tap as a call arrives no longer answers it ([#652](https://github.com/115jon/yap/issues/652)) ([34997cf](https://github.com/115jon/yap/commit/34997cf5de2a45cb93cfe67693aa8747b2fae147))
* **native:** 🐛 one call at a time while the server answers ([#685](https://github.com/115jon/yap/issues/685)) ([7490030](https://github.com/115jon/yap/commit/7490030c79a683ce2d97ed3d8c1164adaa0b7870))

## [0.18.1](https://github.com/115jon/yap/compare/qt-android-v0.18.0...qt-android-v0.18.1) (2026-12-23)


### Bug Fixes

* **native:** kick, ban and channel permission edits follow the server's rules ([#516](https://github.com/115jon/yap/issues/516)) ([03bcd23](https://github.com/115jon/yap/commit/03bcd23963e613a28780d4f19313b321df035eac))

## [0.18.0](https://github.com/115jon/yap/compare/qt-android-v0.17.2...qt-android-v0.18.0) (2026-12-21)


### Features

* **native:** notify on Android when people join a voice channel ([#500](https://github.com/115jon/yap/issues/500)) ([9e676a7](https://github.com/115jon/yap/commit/9e676a7cdc95ca0e2ceae46e7003ec2b19546539))
* **native:** show a card or a Windows toast when someone joins a voice channel ([#499](https://github.com/115jon/yap/issues/499)) ([c058207](https://github.com/115jon/yap/commit/c0582070addb3298a3057b244af59042369c3a45))


### Bug Fixes

* **deps:** 🐛 move the other rust lockfiles off yanked serde ([#489](https://github.com/115jon/yap/issues/489)) ([5be373a](https://github.com/115jon/yap/commit/5be373a5b1e7c75ac6c87461096010d1bec4e27e))


### Performance Improvements

* cache kova sessions, batch d1 reads and boot natives from one request ([#418](https://github.com/115jon/yap/issues/418)) ([78358ba](https://github.com/115jon/yap/commit/78358ba0f489ed1643a5d1e02587ecb95183b5d5))

## [0.17.2](https://github.com/115jon/yap/compare/qt-android-v0.17.1...qt-android-v0.17.2) (2026-12-03)


### Bug Fixes

* **native:** fix three phone issues found in the e2e pass ([#405](https://github.com/115jon/yap/issues/405)) ([93218f9](https://github.com/115jon/yap/commit/93218f9f55e4d58d28c6da13b0ef3fef8e7701cf))

## [0.17.1](https://github.com/115jon/yap/compare/qt-android-v0.17.0...qt-android-v0.17.1) (2026-12-02)


### Bug Fixes

* **native:** 🐛 keep the sheet video playing through full screen ([#402](https://github.com/115jon/yap/issues/402)) ([e294b86](https://github.com/115jon/yap/commit/e294b86fafb5f10b011f8b9d7af429d4f94c17c2))

## [0.17.0](https://github.com/115jon/yap/compare/qt-android-v0.16.0...qt-android-v0.17.0) (2026-11-30)


### Features

* **native:** drag the media sheet from the video itself and play media tab videos in one tap ([61ceddf](https://github.com/115jon/yap/commit/61ceddfaf8250bd9ced2d20a3ec1d09ce6bd1bed))
* **native:** swipe embed carousels and open photos on a profile board ([61ceddf](https://github.com/115jon/yap/commit/61ceddfaf8250bd9ced2d20a3ec1d09ce6bd1bed))


### Bug Fixes

* **native:** keep call page text off the video and give the channel name the header's room ([61ceddf](https://github.com/115jon/yap/commit/61ceddfaf8250bd9ced2d20a3ec1d09ce6bd1bed))

## [0.16.0](https://github.com/115jon/yap/compare/qt-android-v0.15.1...qt-android-v0.16.0) (2026-11-30)


### Features

* **native:** make mobile sheets and drawers follow the finger ([#396](https://github.com/115jon/yap/issues/396)) ([9e1c473](https://github.com/115jon/yap/commit/9e1c473fe1bea400faf621ff2735a41d53e0605f))
* **native:** replace loading text with dithered skeletons ([#397](https://github.com/115jon/yap/issues/397)) ([1399b6d](https://github.com/115jon/yap/commit/1399b6dc1e8ef160c7d6bc5c8499b511138391b3))

## [0.15.1](https://github.com/115jon/yap/compare/qt-android-v0.15.0...qt-android-v0.15.1) (2026-11-29)


### Bug Fixes

* **native:** 🐛 keep profiles and roles on screen when reopened ([#388](https://github.com/115jon/yap/issues/388)) ([769b071](https://github.com/115jon/yap/commit/769b071bdd88a580d9f6df7be2c5f8b14394f134))
* **native:** 🐛 update url for RUSTSEC-2026-0592 ([#393](https://github.com/115jon/yap/issues/393)) ([5f0a691](https://github.com/115jon/yap/commit/5f0a6911728e822471d3c73b7379d80c8f04940d))
* **native:** fix settings back, presence rows and call avatars ([#392](https://github.com/115jon/yap/issues/392)) ([9200d91](https://github.com/115jon/yap/commit/9200d914d424d1b305b3643808f86f618c6d8bbe))
* **native:** stop long lists freezing the phone with a screen reader ([#391](https://github.com/115jon/yap/issues/391)) ([a73d3f9](https://github.com/115jon/yap/commit/a73d3f9ee8a0d8abb5dc00dc85505b00a4aaab51))

## [0.15.0](https://github.com/115jon/yap/compare/qt-android-v0.14.0...qt-android-v0.15.0) (2026-11-17)


### Features

* **native:** add channel media, links and files to the phone ([#375](https://github.com/115jon/yap/issues/375)) ([b4dab2e](https://github.com/115jon/yap/commit/b4dab2e55c57e3dd19d19805b83646ee1cecbe92))
* **native:** import custom ui sounds on the phone ([#382](https://github.com/115jon/yap/issues/382)) ([f8df383](https://github.com/115jon/yap/commit/f8df383e8d133175c1f466e43ac6999d4b6734ee))
* **native:** move people between voice channels and set the channel status on the phone ([#378](https://github.com/115jon/yap/issues/378)) ([c4f94ac](https://github.com/115jon/yap/commit/c4f94acfa116fb7aa65c361d42ab43993d736620))
* **native:** set join and leave sounds on the phone ([#376](https://github.com/115jon/yap/issues/376)) ([c459055](https://github.com/115jon/yap/commit/c4590550b97ea258c7ad49f54a73fc1a2ac3b68f))
* **native:** show sign-in methods, change the username and manage shared links on the phone ([#380](https://github.com/115jon/yap/issues/380)) ([f57a7d0](https://github.com/115jon/yap/commit/f57a7d0cdbc7ba154e279e25dea6c38f6407afff))
* **native:** show the server audit log on the phone, with type and member filters and older pages ([#373](https://github.com/115jon/yap/issues/373)) ([cb70af2](https://github.com/115jon/yap/commit/cb70af2c1d147e4e4bb7d55d4a9afb8dd14a7748))

## [0.14.0](https://github.com/115jon/yap/compare/qt-android-v0.13.2...qt-android-v0.14.0) (2026-11-16)


### Features

* **native:** ✨ play videos and embed players in the app ([#371](https://github.com/115jon/yap/issues/371)) ([4d4f046](https://github.com/115jon/yap/commit/4d4f046d9cba70ed24827eab96134e22a0b21b21))
* **native:** phone settings become a searchable hub of pages ([#368](https://github.com/115jon/yap/issues/368)) ([b156bca](https://github.com/115jon/yap/commit/b156bcacfd20a70034d323abf641b4fca05445b0))

## [0.13.2](https://github.com/115jon/yap/compare/qt-android-v0.13.1...qt-android-v0.13.2) (2026-11-16)


### Bug Fixes

* **native:** lists follow the finger and fling as far as android's, and sheets drag from the handle ([#359](https://github.com/115jon/yap/issues/359)) ([b963c60](https://github.com/115jon/yap/commit/b963c609c74ec46cd7332a1c3d91b8c748ce1622))

## [0.13.1](https://github.com/115jon/yap/compare/qt-android-v0.13.0...qt-android-v0.13.1) (2026-11-15)


### Bug Fixes

* **native:** drawer and sheet drags no longer lose the finger to the list behind ([#351](https://github.com/115jon/yap/issues/351)) ([299ff9a](https://github.com/115jon/yap/commit/299ff9ac5f7d840e9fca3f92595817839dbc71e8))

## [0.13.0](https://github.com/115jon/yap/compare/qt-android-v0.12.0...qt-android-v0.13.0) (2026-11-15)


### Features

* **notifications:** message pushes carry ids only; android fetches the text ([#345](https://github.com/115jon/yap/issues/345)) ([ae092be](https://github.com/115jon/yap/commit/ae092beac335cfe67dbfdb1714c9344f9bf430c3))

## [0.12.0](https://github.com/115jon/yap/compare/qt-android-v0.11.1...qt-android-v0.12.0) (2026-11-15)


### Features

* **native:** ✨ add call health and per-person volume to the phone call ([f946f54](https://github.com/115jon/yap/commit/f946f5416840d4511cc6e69b08a1c72233110cf1))
* **native:** ✨ add listen together to the phone call ([1477235](https://github.com/115jon/yap/commit/1477235cdc53b9a366cc27e1d1eeaa2072dce7e8))
* **native:** ✨ add pins and a channel's thread list to the phone ([97528a9](https://github.com/115jon/yap/commit/97528a9c2d40b49b32724bcdeb9a9e700ffe4946))
* **native:** ✨ add sound, privacy and plan settings to the phone ([27c0c95](https://github.com/115jon/yap/commit/27c0c952fcbe503f561253e4a83eda5e294d4419))
* **native:** ✨ add the shop, name styles and collectibles on the phone ([05a05ab](https://github.com/115jon/yap/commit/05a05ab9a7ddb941ec04e73bdd45367952d4a8f1))
* **native:** ✨ add the soundboard to calls on the phone ([e9b335c](https://github.com/115jon/yap/commit/e9b335c552c2684fbed22557e0a96070064da435))
* **native:** ✨ add, join and leave servers and make channels on phones ([88053d6](https://github.com/115jon/yap/commit/88053d659a374c6c5af44503e11199e3c5dd2c02))
* **native:** ✨ cap bottom sheets at 640dp on wide screens ([cf52fa9](https://github.com/115jon/yap/commit/cf52fa938f88b979c489ce6295a8ea4e95f4dd61))
* **native:** ✨ keep talkback inside open sheets ([60e3111](https://github.com/115jon/yap/commit/60e311177472653734ef6d47d39207ee28bdacc5))
* **native:** ✨ offer a redacted crash report after a crash ([cc94a0e](https://github.com/115jon/yap/commit/cc94a0ec2ee43d369ae053182c396e1bb91f5058))
* **native:** ✨ play soundboard clips and ui sounds on android ([f1d865a](https://github.com/115jon/yap/commit/f1d865a6dca9cadab9506e64901f4573d09cb5a7))
* **native:** ✨ play videos and sound previews on android's player ([f05919c](https://github.com/115jon/yap/commit/f05919c73e9372099b422600b3c87a9c8434867c))
* **native:** ✨ put the phone's thread reply on the composer core ([831f0a5](https://github.com/115jon/yap/commit/831f0a507b1539d8a250ef67484abf9c2ecd757a))
* **native:** ✨ search messages on the phone ([4bf2f6e](https://github.com/115jon/yap/commit/4bf2f6e45b954bd4f078e9dd20e8ec75f444fbbf))
* **native:** ✨ send the phone's camera in calls ([69e7b87](https://github.com/115jon/yap/commit/69e7b87f25181cc27194e32293b41b781109446e))
* **native:** ✨ share pictures, files and links into yap ([e280629](https://github.com/115jon/yap/commit/e2806295a3cf2a5598a3afe77aaa55325cbc241e))
* **native:** ✨ share the phone's screen in calls ([cbb68cb](https://github.com/115jon/yap/commit/cbb68cb8c7aa39930367aa7d90dd3f4b9a868e9a))
* **native:** ✨ show a video banner's first frame on the phone ([70a02a4](https://github.com/115jon/yap/commit/70a02a4a225ca37e6198da331ce65695669bcce7))
* **native:** ✨ show badges, collectibles and friend actions on profiles ([6cf562d](https://github.com/115jon/yap/commit/6cf562d2537c5c34bafae1442ad64cf0ddf9f6e6))
* **native:** ✨ show the profile board on the phone's profile ([df2212d](https://github.com/115jon/yap/commit/df2212d2d9552c561b1bc889492d36d3564ccee1))
* **native:** ✨ verify the web's links on android ([26c6686](https://github.com/115jon/yap/commit/26c6686d6c15dd9f6951d677cbe2238e2e19c11f))
* **native:** keep talkback inside open sheets and fit sheets on tablets ([c0ffb88](https://github.com/115jon/yap/commit/c0ffb88d81601ca47ef6ed70b2602e2ae9ff019f))
* **native:** play videos and sound previews on android's player ([fc0d678](https://github.com/115jon/yap/commit/fc0d67855b7372e6966af620738c1e95856f3116))
* **native:** share pictures, files and links into yap ([40456e1](https://github.com/115jon/yap/commit/40456e1c31a3a7e7f6bbec7d6fae19ca2c51098d))


### Bug Fixes

* **native:** 🐛 draw the yap name effects on the phone ([108042b](https://github.com/115jon/yap/commit/108042b99f6c4f119db29f2ad257455460a98e00))
* **native:** 🐛 keep one crash report per crashed process ([f43f3e4](https://github.com/115jon/yap/commit/f43f3e417b9cae5c06b3b463dd507f09a63e92c6))
* **native:** 🐛 keep the shop's sheet and picker usable on short screens ([9238f03](https://github.com/115jon/yap/commit/9238f03dada49c785b65a5039bf2071126572c27))
* **native:** 🐛 open the privacy policy on the site ([fdf589a](https://github.com/115jon/yap/commit/fdf589ad952b06006094f057e5b7a6bb11d67302))

## [0.11.1](https://github.com/115jon/yap/compare/qt-android-v0.11.0...qt-android-v0.11.1) (2026-11-14)


### Bug Fixes

* **native:** 🐛 open yap://signin links on android ([cd50ea8](https://github.com/115jon/yap/commit/cd50ea8be6e4b819d17d22869922169c971314a4))
* **web:** let public pages scroll on phones and open the android app after sign-in ([9586c41](https://github.com/115jon/yap/commit/9586c419e22f96a519234f49b5dfb43d4edf5d40))

## [0.11.0](https://github.com/115jon/yap/compare/qt-android-v0.10.0...qt-android-v0.11.0) (2026-11-14)


### Features

* **chat:** block stops direct messages and hides blocked users' messages ([e2077b0](https://github.com/115jon/yap/commit/e2077b069185f89eca2c0aac55ce10af308c23cb))
* **native:** ✨ show blocks in the phone's dm composer and call page ([534d9f3](https://github.com/115jon/yap/commit/534d9f3e5ffc446e33b6256fd5bc22818271ce84))

## [0.10.0](https://github.com/115jon/yap/compare/qt-android-v0.9.0...qt-android-v0.10.0) (2026-11-14)


### Features

* **account:** delete your account with a 30-day grace period ([53cc511](https://github.com/115jon/yap/commit/53cc511d3c7ad30c2eaffe185e7ec59f80739328))

## [0.9.0](https://github.com/115jon/yap/compare/qt-android-v0.8.1...qt-android-v0.9.0) (2026-11-14)


### Features

* **native:** ✨ add open source licences to settings about ([0aa234a](https://github.com/115jon/yap/commit/0aa234a2c7f34820bc44c575b17b7e2898eeaf79))


### Bug Fixes

* **native:** 🐛 ship third-party licence texts with the apps ([c4118f6](https://github.com/115jon/yap/commit/c4118f66703bd658c8235a63b1f2f1c0df3d6b78))
* **native:** 🐛 show mark as sensitive only on images and videos ([241f069](https://github.com/115jon/yap/commit/241f0695bf8a2df178d22f548f6c974d6b2455b5))
* **native:** ship third-party licence texts with the apps ([925573e](https://github.com/115jon/yap/commit/925573e7e964c5afcfe1e21a00c62ee6cb69ab8a))

## [0.8.1](https://github.com/115jon/yap/compare/qt-android-v0.8.0...qt-android-v0.8.1) (2026-11-14)


### Bug Fixes

* **api:** route third-party media through a signed media proxy ([01e1d39](https://github.com/115jon/yap/commit/01e1d3994ea8389954a950601b2fe862e56f29b3))

## [0.8.0](https://github.com/115jon/yap/compare/qt-android-v0.7.0...qt-android-v0.8.0) (2026-11-13)


### Features

* **desktop-native:** ✨ float the account plate and grow a panel from it ([ce2b138](https://github.com/115jon/yap/commit/ce2b138ba9ad9805ad7b9b294e45251084e1a0c3))
* **desktop-native:** ✨ float the chat header and compact it on scroll ([5008b48](https://github.com/115jon/yap/commit/5008b483db8befdd496b2bb59a78d456bcca0196))
* **desktop-native:** ✨ link edit profile from the account panel ([69ed4cc](https://github.com/115jon/yap/commit/69ed4cc64138940fde2b2108a4f0355aa9d5d9ac))

## [0.7.0](https://github.com/115jon/yap/compare/qt-android-v0.6.1...qt-android-v0.7.0) (2026-11-13)


### Features

* **desktop-native:** ✨ edit your profile on the phone ([90ff7a1](https://github.com/115jon/yap/commit/90ff7a1fcddf536769fc9df7cb6b4900c98583f0))

## [0.6.1](https://github.com/115jon/yap/compare/qt-android-v0.6.0...qt-android-v0.6.1) (2026-11-13)


### Bug Fixes

* **desktop-native:** 🐛 stop pulling a watched share no page shows ([4d88cc5](https://github.com/115jon/yap/commit/4d88cc5cf23da974ddc749b7c843327b3fc0880c))

## [0.6.0](https://github.com/115jon/yap/compare/qt-android-v0.5.0...qt-android-v0.6.0) (2026-11-13)


### Features

* **desktop-native:** ✨ ring, answer and start dm calls on android ([b5e5075](https://github.com/115jon/yap/commit/b5e507542802a6e8602e22c556ba5d65f5ea4e3f))

## [0.5.0](https://github.com/115jon/yap/compare/qt-android-v0.4.0...qt-android-v0.5.0) (2026-11-13)


### Features

* **desktop-native:** ✨ add gifs and stickers to the phone composer ([ac7c584](https://github.com/115jon/yap/commit/ac7c58432d2959bc6288e6a6946176faa104d723))
* **desktop-native:** ✨ save images from the phone viewer to the gallery ([0c58719](https://github.com/115jon/yap/commit/0c58719a038a2579de8264d51da0e5cef2626be4))
* **desktop-native:** ✨ share and open server invites on android ([bf83624](https://github.com/115jon/yap/commit/bf83624243c2b00658868c6996a4819a0efe1c8e))
* **desktop-native:** gifs and stickers in the phone composer, save image ([c62b94d](https://github.com/115jon/yap/commit/c62b94dec85b9acda3f1bd3064acab30744488b3))
* **desktop-native:** share and open server invites in the android app ([3d20e13](https://github.com/115jon/yap/commit/3d20e132069d8544122f438f1c9e2b471d49baad))

## [0.4.0](https://github.com/115jon/yap/compare/qt-android-v0.3.2...qt-android-v0.4.0) (2026-11-13)


### Features

* **desktop-native:** ✨ offer view and create thread in the phone sheet ([cbfcc6f](https://github.com/115jon/yap/commit/cbfcc6fd833358974489fc7985decdb916ed29c3))

## [0.3.2](https://github.com/115jon/yap/compare/qt-android-v0.3.1...qt-android-v0.3.2) (2026-11-12)


### Bug Fixes

* **desktop-native:** 🐛 drop the notification summary with its last chat ([d547cf9](https://github.com/115jon/yap/commit/d547cf99c19a263aff2523c79bcfb12d11b19380))
* **desktop-native:** 🐛 end mark as read's calls by one deadline ([21f8d76](https://github.com/115jon/yap/commit/21f8d765f13d011c7a5cf8ea3cd26aea9947f96d))
* **desktop-native:** 🐛 ignore the window overflow while it rotates ([987b199](https://github.com/115jon/yap/commit/987b19963ff84b89233f8edd322fda3ce70d14eb))
* **desktop-native:** 🐛 keep bottom bars clear of gestures and captions ([d7bd92b](https://github.com/115jon/yap/commit/d7bd92b19ed28a6e5c522d6334078d1f000277f3))
* **desktop-native:** 🐛 keep the chat list and composer off the cutout ([e349b7e](https://github.com/115jon/yap/commit/e349b7e42d9f7e6eef2220d94f9ba9ee6802cd96))
* **desktop-native:** 🐛 post no summary for a message that did not show ([6ee45fc](https://github.com/115jon/yap/commit/6ee45fc6f13c84b7ce62d117d47879dbf9bef560))
* **desktop-native:** 🐛 say reconnecting when only the app is blocked ([1d71de6](https://github.com/115jon/yap/commit/1d71de672016758b7b56aa71bcb7bbac120ff9ae))
* **desktop-native:** 🐛 send notification actions from the background ([f71bc33](https://github.com/115jon/yap/commit/f71bc33ee2a917318f7e3fd5bbfc747825da1b3f))
* **desktop-native:** qt android notification actions in the background, resume reconnect, gesture, pop-up and cutout insets ([ad4caa3](https://github.com/115jon/yap/commit/ad4caa329082968dea50c617b1d9c4b1f11b2ba3))

## [0.3.1](https://github.com/115jon/yap/compare/qt-android-v0.3.0...qt-android-v0.3.1) (2026-11-12)


### Bug Fixes

* **desktop-native:** 🐛 ask for the fastest refresh rate in the qt app ([403abcf](https://github.com/115jon/yap/commit/403abcf0abf38ba53467916d928d65e03a3e9d63))
* **desktop-native:** 🐛 clear a qt push's mentions on mark as read ([d56621c](https://github.com/115jon/yap/commit/d56621c59dbb7afb1cf33c95add3897821040086))
* **desktop-native:** 🐛 keep the qt chat list off an open sheet ([8bc34d1](https://github.com/115jon/yap/commit/8bc34d1d432c432ae74f5d4b8aaffd4cd5dd412b))
* **desktop-native:** 🐛 let a slow drag on a message open the qt drawer ([3f72d2c](https://github.com/115jon/yap/commit/3f72d2c636c70509f42d69e67d3672cbea195dfb))
* **desktop-native:** 🐛 open a tapped notification's channel in qt ([d96a99e](https://github.com/115jon/yap/commit/d96a99e0dcd621a1f61442008ce939d13f9357a7))
* **desktop-native:** 🐛 take each back gesture once in the qt app ([fb07b99](https://github.com/115jon/yap/commit/fb07b99831656cb64ef37ed59b29dae0be58b373))
* **desktop-native:** qt android back, sheet taps, slow pan, notification taps, mark as read, refresh rate ([cc36f4a](https://github.com/115jon/yap/commit/cc36f4a593a117789239affc994f06d1a411be8b))
