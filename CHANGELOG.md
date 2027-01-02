# Changelog

## [4.14.0](https://github.com/115jon/yap/compare/v4.13.1...v4.14.0) (2027-01-02)


### Features

* **chat:** ✨ open message links inside the app ([#712](https://github.com/115jon/yap/issues/712)) ([4661520](https://github.com/115jon/yap/commit/46615200231d680a102d9f28ff8c49801ae8ae1b))
* **web:** ✨ add the Bow Wow theme ([#641](https://github.com/115jon/yap/issues/641)) ([68f611c](https://github.com/115jon/yap/commit/68f611c1aae740621ade5dd6e85db162d1caad75))
* **web:** ✨ add the Over 9000 theme ([#639](https://github.com/115jon/yap/issues/639)) ([495ed62](https://github.com/115jon/yap/commit/495ed628d8b32ad62361e11afa0ae11d577653ab))
* **web:** ✨ add the Straw Hat Yap theme ([#638](https://github.com/115jon/yap/issues/638)) ([858f9cc](https://github.com/115jon/yap/commit/858f9ccc759d26a7f6465a72ee6cd623d6ffa62a))
* **web:** ✨ add the Yapracadabra theme ([#643](https://github.com/115jon/yap/issues/643)) ([cb31a78](https://github.com/115jon/yap/commit/cb31a780f4d97356ba63c9888707bd245334a9a3))
* **web:** ✨ choose the theme and light or dark separately ([#631](https://github.com/115jon/yap/issues/631)) ([8455d45](https://github.com/115jon/yap/commit/8455d45e49f5de8b2b2782670cddb2d6ecd0e27b))
* **web:** ✨ let Yappy answer a pressed theme card ([#633](https://github.com/115jon/yap/issues/633)) ([b1cfdbb](https://github.com/115jon/yap/commit/b1cfdbb284fe526bac2981986342ec450004dd09))
* **web:** ✨ let Yappy answer presses of the home button ([#632](https://github.com/115jon/yap/issues/632)) ([56d7c03](https://github.com/115jon/yap/commit/56d7c03d9038ecee545834a233cf1c7fe764fba1))
* **web:** ✨ store the synced theme as a family and a mode ([#610](https://github.com/115jon/yap/issues/610)) ([5f3f3c7](https://github.com/115jon/yap/commit/5f3f3c77450336fd25fa740fcf43677dd2dbcfc6))


### Bug Fixes

* **auth:** 🐛 give session checks one five-second deadline ([#554](https://github.com/115jon/yap/issues/554)) ([cbd655b](https://github.com/115jon/yap/commit/cbd655b9f700bf7221cb4e31ace53ae30ddfb0e0))
* **auth:** 🐛 reach the sign-in page after a sign-out elsewhere ([#698](https://github.com/115jon/yap/issues/698)) ([fd2c8aa](https://github.com/115jon/yap/commit/fd2c8aaafe99f083641550da7f5075c971bcf874))
* **calls:** 🐛 a refused call no longer hides an incoming one ([#682](https://github.com/115jon/yap/issues/682)) ([dceac1a](https://github.com/115jon/yap/commit/dceac1a4a7783e8b85b535752a4c314e66919abd))
* **calls:** 🐛 a ring outlasts a place kept for a lost connection ([#673](https://github.com/115jon/yap/issues/673)) ([0d6d5d9](https://github.com/115jon/yap/commit/0d6d5d9d01b50b61e5ce8fc3dac2b9ef31b1eae2))
* **calls:** 🐛 ask before joining another call ends this one ([#700](https://github.com/115jon/yap/issues/700)) ([8bdf595](https://github.com/115jon/yap/commit/8bdf595b115061b742888acf12a84e1c3695b3b9))
* **calls:** 🐛 keep an incoming call when another one is started ([#676](https://github.com/115jon/yap/issues/676)) ([bd1e327](https://github.com/115jon/yap/commit/bd1e3277c9b4e9979beb0625ee1cd6c9929603db))
* **calls:** 🐛 keep the name and clear the tick in call questions ([#702](https://github.com/115jon/yap/issues/702)) ([745facb](https://github.com/115jon/yap/commit/745facb81c66b4728270a7ad7d90812ece34f186))
* **calls:** 🐛 leaving a call no longer cancels a ring just started ([#670](https://github.com/115jon/yap/issues/670)) ([e4eed5f](https://github.com/115jon/yap/commit/e4eed5f8cdfbdde6c148dd14379a466936e51d5a))
* **calls:** 🐛 name who you are calling in the switch question ([#699](https://github.com/115jon/yap/issues/699)) ([c172606](https://github.com/115jon/yap/commit/c17260673b0c10c764bce760ff5d1bf3d2140841))
* **calls:** 🐛 say when someone can't be reached ([#683](https://github.com/115jon/yap/issues/683)) ([370ff28](https://github.com/115jon/yap/commit/370ff282b47f7d82b346276ba2014e365adc3736))
* **calls:** 🐛 someone who is ringing a friend is busy to others ([#681](https://github.com/115jon/yap/issues/681)) ([4bc3b94](https://github.com/115jon/yap/commit/4bc3b94179ccf58bd7ce5d751e7d26721a476c53))
* **calls:** 🐛 the call button joins a call the other person is in ([#675](https://github.com/115jon/yap/issues/675)) ([671f914](https://github.com/115jon/yap/commit/671f914d01244c1cd93b055202415bb82c394750))
* **chat:** 🐛 a jump to a message is not lost on a busy device ([#678](https://github.com/115jon/yap/issues/678)) ([97bcfeb](https://github.com/115jon/yap/commit/97bcfebf0a52edaf635a3edf39070fa1ebf5d1d8))
* **chat:** 🐛 a message is not stored without its file ([#679](https://github.com/115jon/yap/issues/679)) ([32bc5ed](https://github.com/115jon/yap/commit/32bc5ed0d78bea25990b8d74210ae6eabf9a15a9))
* **chat:** 🐛 a refused edit gives the typed text back ([#689](https://github.com/115jon/yap/issues/689)) ([1211850](https://github.com/115jon/yap/commit/12118504a46f7723de374b54a920e38c7a7b9569))
* **chat:** 🐛 an unfinished edit survives a look at another channel ([#688](https://github.com/115jon/yap/issues/688)) ([3d3a442](https://github.com/115jon/yap/commit/3d3a44217851f7fae9a40c87d5b8b02e538ccd40))
* **chat:** 🐛 end a call that keeps ringing after the connection is lost ([#694](https://github.com/115jon/yap/issues/694)) ([c1db57c](https://github.com/115jon/yap/commit/c1db57cd511fa862a52e948e5a704e7109d4abac))
* **chat:** 🐛 ignore a late reply to a declined call ([#696](https://github.com/115jon/yap/issues/696)) ([5d89ce4](https://github.com/115jon/yap/commit/5d89ce45eb357634cf865b69fce678d78c75feac))
* **chat:** 🐛 joining a call ends the ring to someone else ([#680](https://github.com/115jon/yap/issues/680)) ([2374200](https://github.com/115jon/yap/commit/237420065d4cbeb27a77c9f3b734a9805b74e904))
* **chat:** 🐛 keep the open chat when joining its voice channel ([#692](https://github.com/115jon/yap/issues/692)) ([b80e83a](https://github.com/115jon/yap/commit/b80e83a37ac8a59b84a5780102e4128fe957de7a))
* **chat:** 🐛 keep the place after reading on from a jump ([#710](https://github.com/115jon/yap/issues/710)) ([93b6cc0](https://github.com/115jon/yap/commit/93b6cc0c699e5e9ef548680eff6a9980b53d84d6))
* **chat:** 🐛 keep the place at the end of a loaded part ([#711](https://github.com/115jon/yap/issues/711)) ([4f28c24](https://github.com/115jon/yap/commit/4f28c2411adb4464043d92d6621d9f4d3d1244f9))
* **chat:** 🐛 let taps in a message reach their target ([#713](https://github.com/115jon/yap/issues/713)) ([5e16e16](https://github.com/115jon/yap/commit/5e16e16515f6ad7815d2b8010fb1a8876e273b50))
* **chat:** 🐛 make escape and arrows work in the image viewer ([#706](https://github.com/115jon/yap/issues/706)) ([834f2a0](https://github.com/115jon/yap/commit/834f2a05cbd2c3b9207ad99a8213780684ad4636))
* **chat:** 🐛 open a voice channel's chat while in another call ([#690](https://github.com/115jon/yap/issues/690)) ([e515cb3](https://github.com/115jon/yap/commit/e515cb388044958d549d36050ffe724e7452c1fe))
* **chat:** 🐛 open the chat for a link to a voice channel message ([#701](https://github.com/115jon/yap/issues/701)) ([61deede](https://github.com/115jon/yap/commit/61deedecd6e9a497a15a0979d8566922a7241f77))
* **chat:** 🐛 return to the exact spot in a channel ([#709](https://github.com/115jon/yap/issues/709)) ([0cc7389](https://github.com/115jon/yap/commit/0cc738927a97f24201d586f2b3c82183b92f1089))
* **chat:** 🐛 say which file stopped a message, send without it ([#691](https://github.com/115jon/yap/issues/691)) ([b8b42a1](https://github.com/115jon/yap/commit/b8b42a1c09ddd17be2fb65436a76a2041d808e53))
* **chat:** 🐛 show a voice chat only on the channel it was opened on ([#693](https://github.com/115jon/yap/issues/693)) ([1515ca7](https://github.com/115jon/yap/commit/1515ca7d419eb4e39141d76096f9499b1d86e59a))
* **chat:** the address names the open chat after the page goes ([#695](https://github.com/115jon/yap/issues/695)) ([173ca83](https://github.com/115jon/yap/commit/173ca834a7450c2ccdb2fc3b4669b361a2d491f6))
* **gateway:** 🐛 keep one status across a person's devices ([#617](https://github.com/115jon/yap/issues/617)) ([b789a42](https://github.com/115jon/yap/commit/b789a42701ade4e85fa6351f381d17442ffb2813))
* **native:** 🐛 a new ring no longer ends a call joined again ([#671](https://github.com/115jon/yap/issues/671)) ([145db4e](https://github.com/115jon/yap/commit/145db4eba91e1941ba7f19fdc2547cb5cdce9855))
* **native:** 🐛 a refused call no longer hides an incoming one ([#684](https://github.com/115jon/yap/issues/684)) ([48527e0](https://github.com/115jon/yap/commit/48527e01dd614e522dae89e3e7dc2eb9f6d86376))
* **native:** 🐛 a tap as a call arrives no longer answers it ([#652](https://github.com/115jon/yap/issues/652)) ([34997cf](https://github.com/115jon/yap/commit/34997cf5de2a45cb93cfe67693aa8747b2fae147))
* **native:** 🐛 end mark unread when you send a message ([#595](https://github.com/115jon/yap/issues/595)) ([2ad2a67](https://github.com/115jon/yap/commit/2ad2a67b18fbc5c1177cc604a7af5b745f0b2ca8))
* **native:** 🐛 hide the new messages banner after a send ([#606](https://github.com/115jon/yap/issues/606)) ([65ad972](https://github.com/115jon/yap/commit/65ad972baac8612692f6adc88680c8502d6c99ea))
* **native:** 🐛 keep an answered edit when an older page lands ([#600](https://github.com/115jon/yap/issues/600)) ([516c004](https://github.com/115jon/yap/commit/516c0042e4500bfa8f302da5597e4b391b052abb))
* **native:** 🐛 keep an edit that arrives while a thread loads ([#603](https://github.com/115jon/yap/issues/603)) ([d56b09a](https://github.com/115jon/yap/commit/d56b09a9f4f19f8f5692e681814ea9d86c9efc39))
* **native:** 🐛 keep an edit when the echo of the send arrives late ([#602](https://github.com/115jon/yap/issues/602)) ([a683ce2](https://github.com/115jon/yap/commit/a683ce2cd65300892e6f3f8385a9207b628e7058))
* **native:** 🐛 keep an unsaved edit out of the disk cache ([#599](https://github.com/115jon/yap/issues/599)) ([d74226d](https://github.com/115jon/yap/commit/d74226d46b8c18edd9ad71b36ec62cef3381d747))
* **native:** 🐛 keep live messages and edits when chat history loads ([#585](https://github.com/115jon/yap/issues/585)) ([018cf0b](https://github.com/115jon/yap/commit/018cf0bc1de34af3f3d89fde62a6cbcbe1e7215a))
* **native:** 🐛 keep reads and mark unread in the order you press them ([#596](https://github.com/115jon/yap/issues/596)) ([4efe41b](https://github.com/115jon/yap/commit/4efe41b670f2d936a1f7d98fc9f78781b2291c98))
* **native:** 🐛 keep the pinned messages in step with an edit ([#604](https://github.com/115jon/yap/issues/604)) ([45d2bdc](https://github.com/115jon/yap/commit/45d2bdc01d2bcd5e837c64a1429c4a3ae180b439))
* **native:** 🐛 keep your place in chat history after reconnecting ([#582](https://github.com/115jon/yap/issues/582)) ([22b3891](https://github.com/115jon/yap/commit/22b38914efccde87b17af8bf86c8e6e3abdeac9b))
* **native:** 🐛 keep your place when many messages arrive while offline ([#583](https://github.com/115jon/yap/issues/583)) ([f320e26](https://github.com/115jon/yap/commit/f320e26e6b8890bffa0d0a79ba9d72300eac5080))
* **native:** 🐛 keep your place when newer history loads ([#580](https://github.com/115jon/yap/issues/580)) ([0e4f6fa](https://github.com/115jon/yap/commit/0e4f6fa0f22dd80332e2e905f29e298edcf5d7c0))
* **native:** 🐛 leaving a call by the sidebar no longer blocks others ([#674](https://github.com/115jon/yap/issues/674)) ([8779ad2](https://github.com/115jon/yap/commit/8779ad26ca9a7978314e485e6ce0cb37c45fb8d1))
* **native:** 🐛 mark incoming messages read at the visible end of chat ([#579](https://github.com/115jon/yap/issues/579)) ([9800fbf](https://github.com/115jon/yap/commit/9800fbfc083903fa3bbe2125827b4df87b982106))
* **native:** 🐛 mark the last messages read when they fit on screen ([#584](https://github.com/115jon/yap/issues/584)) ([dec9151](https://github.com/115jon/yap/commit/dec91512519182600e2e5871b1902fa711f73859))
* **native:** 🐛 one call at a time while the server answers ([#685](https://github.com/115jon/yap/issues/685)) ([7490030](https://github.com/115jon/yap/commit/7490030c79a683ce2d97ed3d8c1164adaa0b7870))
* **native:** 🐛 open the newest messages when a saved jump fails ([#577](https://github.com/115jon/yap/issues/577)) ([793ea2a](https://github.com/115jon/yap/commit/793ea2ac28c6d8a92c5eeeda6382f5b411c338b1))
* **native:** 🐛 press icon buttons with return and enter ([#626](https://github.com/115jon/yap/issues/626)) ([921f0d3](https://github.com/115jon/yap/commit/921f0d3720701d88f31b9cc1dc10c9bb1507d42c))
* **native:** 🐛 read the channel on the first sign a message was sent ([#597](https://github.com/115jon/yap/issues/597)) ([5038404](https://github.com/115jon/yap/commit/50384046ec50f06081eea18ec6e1aa9943535e35))
* **native:** 🐛 restore a refused unpin with its newest text ([#609](https://github.com/115jon/yap/issues/609)) ([7feb3ca](https://github.com/115jon/yap/commit/7feb3caa73601f966981482afeab14e3294d6919))
* **native:** 🐛 send edits of a message one at a time ([#598](https://github.com/115jon/yap/issues/598)) ([111faa0](https://github.com/115jon/yap/commit/111faa0b44163feae5c4cd3181d2a9b32e3ffa4f))
* **native:** 🐛 send one change per reaction at a time ([#611](https://github.com/115jon/yap/issues/611)) ([15d7ed9](https://github.com/115jon/yap/commit/15d7ed9ccec15281697dc60293356fac6b6a9c62))
* **native:** 🐛 send one read or mark unread at a time ([#607](https://github.com/115jon/yap/issues/607)) ([fd5e9d9](https://github.com/115jon/yap/commit/fd5e9d9d83216a61bf4fa51c926a46a4bd329992))
* **native:** 🐛 settle a reaction answered after switching channel ([#601](https://github.com/115jon/yap/issues/601)) ([b24344a](https://github.com/115jon/yap/commit/b24344a2a0b42c474819276fa32e356c17c95f0d))
* **native:** 🐛 show a block notice only in its own conversation ([#605](https://github.com/115jon/yap/issues/605)) ([cd2f654](https://github.com/115jon/yap/commit/cd2f6544d107f235b8af3687e45fc3ec8d8d1dee))
* **native:** 🐛 show a removed reaction in open threads ([#608](https://github.com/115jon/yap/issues/608)) ([4fe17b5](https://github.com/115jon/yap/commit/4fe17b5b6198d7d08b4cf21f7af7ed76139df174))
* **native:** 🐛 show repeated message edits immediately ([#586](https://github.com/115jon/yap/issues/586)) ([066d04b](https://github.com/115jon/yap/commit/066d04b5cc71cfbffe345518171cec46776b1567))
* **native:** 🐛 show who is online from presence alone ([#624](https://github.com/115jon/yap/issues/624)) ([cdc90f2](https://github.com/115jon/yap/commit/cdc90f2d83543fb11bc3957e58abc7b05c26b032))
* **native:** 🐛 starting or joining a call leaves the one before ([#677](https://github.com/115jon/yap/issues/677)) ([e0f9b7b](https://github.com/115jon/yap/commit/e0f9b7b58278787edfe9171ed8a3f76ccb6188c7))
* **native:** 🐛 typing never answers an incoming call ([#650](https://github.com/115jon/yap/issues/650)) ([53c5418](https://github.com/115jon/yap/commit/53c54186c67fa3f8c3b30918b846a8d5f38772f2))
* **profile:** 🐛 accept copied message links in the quote field ([#714](https://github.com/115jon/yap/issues/714)) ([67414dd](https://github.com/115jon/yap/commit/67414ddee3776da6861d226328fab8116293b617))
* **realtime:** 🐛 a failed access lookup no longer ends updates ([#656](https://github.com/115jon/yap/issues/656)) ([2e53416](https://github.com/115jon/yap/commit/2e53416941ac9ea4484d00ad040567e43a855f92))
* **realtime:** 🐛 a failed lookup no longer drops server events ([#658](https://github.com/115jon/yap/issues/658)) ([b8563fc](https://github.com/115jon/yap/commit/b8563fc957c0988ec07990e8be59dba13dbd9d0a))
* **realtime:** 🐛 deliver events that arrive as a reconnect ends ([#645](https://github.com/115jon/yap/issues/645)) ([ab5c337](https://github.com/115jon/yap/commit/ab5c337c4dcebf1e06d0eb866edb99ff74ff05ae))
* **realtime:** 🐛 end calls in rooms that are late to answer ([#660](https://github.com/115jon/yap/issues/660)) ([d8cd8ae](https://github.com/115jon/yap/commit/d8cd8aecda06d88f6f5bbcdd4e900d81aa4f0730))
* **realtime:** 🐛 end calls that are late after a block or disconnect ([#662](https://github.com/115jon/yap/issues/662)) ([08ff570](https://github.com/115jon/yap/commit/08ff570a2a354d67794e3818d607c4c0024ef3e3))
* **realtime:** 🐛 end the ring for the person who dropped too ([#668](https://github.com/115jon/yap/issues/668)) ([c120ae2](https://github.com/115jon/yap/commit/c120ae21486928303254a96158eb986244ce8af1))
* **realtime:** 🐛 keep a ring when another device of the caller leaves ([#659](https://github.com/115jon/yap/issues/659)) ([18cf7ab](https://github.com/115jon/yap/commit/18cf7ab7e9a6a4d4373dd3721b887decc11dbf12))
* **realtime:** 🐛 keep events and changes that arrive during a lookup ([#648](https://github.com/115jon/yap/issues/648)) ([3853c58](https://github.com/115jon/yap/commit/3853c581389b26b5c152a1ecb87f3800efcfc2d1))
* **server:** 🐛 keep a chosen status when saving it fails ([#621](https://github.com/115jon/yap/issues/621)) ([90cdde4](https://github.com/115jon/yap/commit/90cdde4f55e547a194af62b9e81730fcca86c75f))
* **server:** 🐛 send the status that holds with custom status changes ([#620](https://github.com/115jon/yap/issues/620)) ([30f0851](https://github.com/115jon/yap/commit/30f0851429520f63d5453441169e795f968f3882))
* **ui:** 🐛 keep a question's text while it slides away ([#705](https://github.com/115jon/yap/issues/705)) ([9a3fd46](https://github.com/115jon/yap/commit/9a3fd460d6d4cb883a1f07685449685d94678d1d))
* **voice:** 🐛 ask again when channel access is unknown ([#666](https://github.com/115jon/yap/issues/666)) ([2dd27d7](https://github.com/115jon/yap/commit/2dd27d7dd952103003a039c286e14b2f19d8439f))
* **voice:** 🐛 bound TURN waits and log slow voice joins ([#553](https://github.com/115jon/yap/issues/553)) ([46deb21](https://github.com/115jon/yap/commit/46deb21316a7ff4d99ba7e260f980223591eb431))
* **voice:** 🐛 check calls again when channel access changes ([#664](https://github.com/115jon/yap/issues/664)) ([b59ae03](https://github.com/115jon/yap/commit/b59ae031a5c92501a6fd07e8d9cd0ffc7f4f9f40))
* **voice:** 🐛 show the audio notice after a long session wait ([#566](https://github.com/115jon/yap/issues/566)) ([261fd28](https://github.com/115jon/yap/commit/261fd28add8aa711005940d3bd835a91eb566988))
* **voice:** a call no longer stays silent when its audio connection fails to start ([#552](https://github.com/115jon/yap/issues/552)) ([fe4d2cb](https://github.com/115jon/yap/commit/fe4d2cb442d2c30357d8bd6da16fc3781d69d1e1))
* **voice:** ask sooner for a silent microphone to be published again ([#568](https://github.com/115jon/yap/issues/568)) ([ab66848](https://github.com/115jon/yap/commit/ab668481a1ad7ec842d8e87f9f0ab2a11f969c6b))
* **voice:** recover sooner when someone's mic never arrives ([#538](https://github.com/115jon/yap/issues/538)) ([9171ab7](https://github.com/115jon/yap/commit/9171ab718967fc9f0eecb2cfbdfb2fe3989dbb0c))
* **web:** 🐛 a new ring no longer ends a call joined again ([#669](https://github.com/115jon/yap/issues/669)) ([2d39c3e](https://github.com/115jon/yap/commit/2d39c3e39eeac30e1ac11a32458fb1ad2dd67a97))
* **web:** 🐛 a status that failed to save can be saved again ([#687](https://github.com/115jon/yap/issues/687)) ([7a05339](https://github.com/115jon/yap/commit/7a053393cd6df1e9021390937a287548fb2e147b))
* **web:** 🐛 an inbox notification opens its own message ([#686](https://github.com/115jon/yap/issues/686)) ([63152ad](https://github.com/115jon/yap/commit/63152ad99b75429d1ad4565f575cad881049b1ed))
* **web:** 🐛 ask to turn on sound only when it is blocked ([#649](https://github.com/115jon/yap/issues/649)) ([0cb2f45](https://github.com/115jon/yap/commit/0cb2f45c27a36e6117715e4bdb367290fe80c6d7))
* **web:** 🐛 catch open threads up after a reconnect ([#589](https://github.com/115jon/yap/issues/589)) ([a184944](https://github.com/115jon/yap/commit/a184944f19747716d746490df6ceedd12a5b442e))
* **web:** 🐛 change the theme picker marks together with the page ([#636](https://github.com/115jon/yap/issues/636)) ([70e596f](https://github.com/115jon/yap/commit/70e596fbce0f0c06a6390c3792d51ec01aac0912))
* **web:** 🐛 clear stale audio errors when a call recovers ([#560](https://github.com/115jon/yap/issues/560)) ([ebf6046](https://github.com/115jon/yap/commit/ebf604626bdd7b8c2b3b49ae6acea1f54de0a963))
* **web:** 🐛 close the pin dialog when the channel changes ([#592](https://github.com/115jon/yap/issues/592)) ([62a5170](https://github.com/115jon/yap/commit/62a51700661ab00c3f65bcd8740f55a98aa56268))
* **web:** 🐛 finish jumping to present after chat reconnects ([#573](https://github.com/115jon/yap/issues/573)) ([6454f08](https://github.com/115jon/yap/commit/6454f08ba133fdb1d6d11a08dfe02dc86e06c8d9))
* **web:** 🐛 highlight a message when its jump arrives ([#565](https://github.com/115jon/yap/issues/565)) ([e0c038b](https://github.com/115jon/yap/commit/e0c038b0864f7bb739bfc1dcdc691a8177239398))
* **web:** 🐛 keep a saved place still while pictures load above ([#550](https://github.com/115jon/yap/issues/550)) ([610e01c](https://github.com/115jon/yap/commit/610e01cdb932afc173e356a3f753d31e5f853416))
* **web:** 🐛 keep a thread reply that failed to send ([#591](https://github.com/115jon/yap/issues/591)) ([357e2da](https://github.com/115jon/yap/commit/357e2da609058330d09ca814495adb758dbac9a5))
* **web:** 🐛 keep a toast reopened during dismissal ([#559](https://github.com/115jon/yap/issues/559)) ([dd15b3c](https://github.com/115jon/yap/commit/dd15b3c81fd51fb964b692c9ad77fd78fbcab271))
* **web:** 🐛 keep covered chat unread until the reader returns ([#567](https://github.com/115jon/yap/issues/567)) ([a818e38](https://github.com/115jon/yap/commit/a818e38f965c084e8158d805e1057ec914363481))
* **web:** 🐛 keep delayed edits when link previews arrive first ([#587](https://github.com/115jon/yap/issues/587)) ([7fe1424](https://github.com/115jon/yap/commit/7fe1424bead6ac877c7eac5e8babd7f818a13d34))
* **web:** 🐛 keep floating players clear of call controls ([#557](https://github.com/115jon/yap/issues/557)) ([7b1ad35](https://github.com/115jon/yap/commit/7b1ad35306c2b593878a082edbbd0b96a8534faa))
* **web:** 🐛 keep messages unread while the reader is above the end ([#561](https://github.com/115jon/yap/issues/561)) ([ee150f0](https://github.com/115jon/yap/commit/ee150f0d4f13df49ef3bb2d5895a94d06eecf86b))
* **web:** 🐛 keep older messages in view as pictures load ([#556](https://github.com/115jon/yap/issues/556)) ([9e53781](https://github.com/115jon/yap/commit/9e537811c3c4669f41e00840224f361f594e6488))
* **web:** 🐛 keep open threads in sync with message changes ([#588](https://github.com/115jon/yap/issues/588)) ([af99976](https://github.com/115jon/yap/commit/af99976f7208e7eff168aef29e634ca046edccd9))
* **web:** 🐛 keep sticky errors clear of call controls ([#558](https://github.com/115jon/yap/issues/558)) ([0485113](https://github.com/115jon/yap/commit/048511304657183191566745083cdcd533dc4aa1))
* **web:** 🐛 keep the DM count current while a read is saving ([#563](https://github.com/115jon/yap/issues/563)) ([e5d7016](https://github.com/115jon/yap/commit/e5d70165c733b4279bd6beccc7796673f232e784))
* **web:** 🐛 keep the next page of messages reachable after a jump ([#569](https://github.com/115jon/yap/issues/569)) ([38299bb](https://github.com/115jon/yap/commit/38299bb61ffe082ed443df8c05bf26bfb8618e03))
* **web:** 🐛 keep the open chat's address after going back ([#655](https://github.com/115jon/yap/issues/655)) ([7d6d65b](https://github.com/115jon/yap/commit/7d6d65b54090d355ec341de1b7dc0a446607bd8a))
* **web:** 🐛 keep the theme's header glyph off the menu chevron ([#642](https://github.com/115jon/yap/issues/642)) ([5d5c8b7](https://github.com/115jon/yap/commit/5d5c8b7a4b842cee130c95062d1545cf14877e0d))
* **web:** 🐛 keep typing and clicks from answering or declining a call ([#647](https://github.com/115jon/yap/issues/647)) ([d6b690d](https://github.com/115jon/yap/commit/d6b690d48dfcc69c1482217d6a9d21b82e88f840))
* **web:** 🐛 keep unsent text and files in their own channel ([#654](https://github.com/115jon/yap/issues/654)) ([4b152cd](https://github.com/115jon/yap/commit/4b152cdc5af02cfb6d2864b93806fa298ca73019))
* **web:** 🐛 keep your place in older messages after reconnecting ([#570](https://github.com/115jon/yap/issues/570)) ([fec0bde](https://github.com/115jon/yap/commit/fec0bdec05da9dbb68811a86561561c3456d1058))
* **web:** 🐛 keep your place when chat reconnects ([#572](https://github.com/115jon/yap/issues/572)) ([9e9b86b](https://github.com/115jon/yap/commit/9e9b86b970ab5855ee02bdac185b44d28b6d6945))
* **web:** 🐛 name the fields a profile shows to others ([#612](https://github.com/115jon/yap/issues/612)) ([87416b4](https://github.com/115jon/yap/commit/87416b4e7d634d4f973f29ee568e3a2f4fa3f023))
* **web:** 🐛 open the linked conversation, not Friends ([#646](https://github.com/115jon/yap/issues/646)) ([46e7fdf](https://github.com/115jon/yap/commit/46e7fdf122309ca3e9cc8163a19d1782726a89cb))
* **web:** 🐛 open the unpin dialog before the pins list has loaded ([#590](https://github.com/115jon/yap/issues/590)) ([dc0b9d3](https://github.com/115jon/yap/commit/dc0b9d3a64b05f77f7327629661c05138fd0b8ee))
* **web:** 🐛 read a failed attachment a second time ([#644](https://github.com/115jon/yap/issues/644)) ([7467b2b](https://github.com/115jon/yap/commit/7467b2b3bf72d9409dfc2cc4a144874e1bc48975))
* **web:** 🐛 read incoming messages only at the visible end of chat ([#562](https://github.com/115jon/yap/issues/562)) ([6f8bf28](https://github.com/115jon/yap/commit/6f8bf28ceed8ff47e4fd2d4168cfd01e5d173764))
* **web:** 🐛 retry a failed chat reload before marking messages read ([#571](https://github.com/115jon/yap/issues/571)) ([2edb8ee](https://github.com/115jon/yap/commit/2edb8ee019b2b3cbc9937a6171407480c4560e17))
* **web:** 🐛 ringing someone else now leaves the running call ([#672](https://github.com/115jon/yap/issues/672)) ([2b7dd24](https://github.com/115jon/yap/commit/2b7dd24c798ec8e0b6c527cb7f9bc42d20fcb26c))
* **web:** 🐛 save a first unread position only after the reader moves ([#576](https://github.com/115jon/yap/issues/576)) ([c9f8dc2](https://github.com/115jon/yap/commit/c9f8dc2517245b31a204d72fbc40c90b9d750b46))
* **web:** 🐛 save status choices in order and show a failed one ([#619](https://github.com/115jon/yap/issues/619)) ([51e8cb0](https://github.com/115jon/yap/commit/51e8cb0018177ff14c4b443109dbba8e72c4112a))
* **web:** 🐛 show a status only while the person is connected ([#616](https://github.com/115jon/yap/issues/616)) ([06eb20b](https://github.com/115jon/yap/commit/06eb20b661a3f85eadfd38c9bd969765003d1714))
* **web:** 🐛 show the calendar icon of the date field in light themes ([#625](https://github.com/115jon/yap/issues/625)) ([9be1bb6](https://github.com/115jon/yap/commit/9be1bb6d681840b2e19eb35c91aaf5ed225f887e))
* **web:** 🐛 show the plain Yappy when a theme picture is missing ([#640](https://github.com/115jon/yap/issues/640)) ([1b906dd](https://github.com/115jon/yap/commit/1b906dd6e54a404c61f0b2c62e49b99325c466d7))
* **web:** 🐛 show who is online from presence alone ([#622](https://github.com/115jon/yap/issues/622)) ([4d04901](https://github.com/115jon/yap/commit/4d04901843c98b39472e713a4064d0b22eebb681))
* **web:** 🐛 stop quick theme changes from flashing the page ([#635](https://github.com/115jon/yap/issues/635)) ([49d578f](https://github.com/115jon/yap/commit/49d578fe169efff46c2bac9f6d31ff516359cacd))
* **web:** 🐛 stop tabs undoing each other's theme ([#629](https://github.com/115jon/yap/issues/629)) ([6ddf224](https://github.com/115jon/yap/commit/6ddf2243a44b884786accbed2a06411bcd81214b))
* **web:** 🐛 unpin in the channel the server names ([#593](https://github.com/115jon/yap/issues/593)) ([88a9143](https://github.com/115jon/yap/commit/88a914356d4ff8eaad8afede39f305200ab6911c))
* **web:** a click on a reply's quote no longer hits the hover bar ([#544](https://github.com/115jon/yap/issues/544)) ([04a0c5b](https://github.com/115jon/yap/commit/04a0c5ba084c4260e8506250bace3e7111f25018))
* **web:** deleted messages no longer move the chat away from where you were reading ([#540](https://github.com/115jon/yap/issues/540)) ([39c548e](https://github.com/115jon/yap/commit/39c548ec32d25585b2c3cea1e766bacd88d3db06))
* **web:** Firefox can start the camera and screen share after receiving video ([#536](https://github.com/115jon/yap/issues/536)) ([8385c6d](https://github.com/115jon/yap/commit/8385c6df500c935ccd6fc6f5ce5a402ff8a42428))
* **web:** go back to the newest message when a jump's target is deleted ([#542](https://github.com/115jon/yap/issues/542)) ([e15795c](https://github.com/115jon/yap/commit/e15795c4b573d529fe5829effc7c1e31264cd441))
* **web:** older messages loading mid-jump no longer stop it short ([#548](https://github.com/115jon/yap/issues/548)) ([dc4ebb5](https://github.com/115jon/yap/commit/dc4ebb533853e9cdf333d38f057260833234f0ca))
* **web:** say so when a jump to a message fails ([#545](https://github.com/115jon/yap/issues/545)) ([f55978a](https://github.com/115jon/yap/commit/f55978aef33949e7c52f9ae0519399f2278528cc))
* **web:** say when messages fail to load, with a retry ([#543](https://github.com/115jon/yap/issues/543)) ([e8e77fe](https://github.com/115jon/yap/commit/e8e77fe8636e293d285f0f88d395b83f44453514))
* **web:** show the chosen segment and its ring in forced colours ([#637](https://github.com/115jon/yap/issues/637)) ([2eb18bc](https://github.com/115jon/yap/commit/2eb18bc9a5d91a10fc5ef17d03b180de77ab789e))
* **web:** the hover bar no longer goes missing after a time was hovered ([#546](https://github.com/115jon/yap/issues/546)) ([25cc80d](https://github.com/115jon/yap/commit/25cc80d42ed1e93dd49dd6761df129f4a8620d8a))
* **web:** your own scrolling ends a jump and is undone less often ([#547](https://github.com/115jon/yap/issues/547)) ([936c04d](https://github.com/115jon/yap/commit/936c04d958159112e36e32847c145351231f3fa5))


### Performance Improvements

* ⚡️ load older messages and update presence with far less work ([#627](https://github.com/115jon/yap/issues/627)) ([d168c69](https://github.com/115jon/yap/commit/d168c696299b0be926fcbbe127e359ffb29ddb90))
* **calls:** ⚡️ read access and the room of a direct call together ([#703](https://github.com/115jon/yap/issues/703)) ([7fe4a8e](https://github.com/115jon/yap/commit/7fe4a8e74fa902cd611b453e98b3a7a7787de552))

## [4.13.1](https://github.com/115jon/yap/compare/v4.13.0...v4.13.1) (2026-12-23)


### Bug Fixes

* **native:** camera and screen share no longer fail after a video stops being shown ([#535](https://github.com/115jon/yap/issues/535)) ([1da6230](https://github.com/115jon/yap/commit/1da6230e966f92300e96a84737f257ee162eb8b3))
* **web:** keep the reader's place and the newest message in view ([#533](https://github.com/115jon/yap/issues/533)) ([cf6f741](https://github.com/115jon/yap/commit/cf6f741887cdb9a618006077260cb229a9f00011))
* **web:** keep the reader's place when messages are deleted ([#534](https://github.com/115jon/yap/issues/534)) ([a7351c0](https://github.com/115jon/yap/commit/a7351c02719fb9f41bf070d67169e44a36530e71))
* **web:** show every menu row the window can hold ([#530](https://github.com/115jon/yap/issues/530)) ([deb83c4](https://github.com/115jon/yap/commit/deb83c4bcee0e52a895586bcb6af4f02a17221be))

## [4.13.0](https://github.com/115jon/yap/compare/v4.12.1...v4.13.0) (2026-12-22)


### Features

* **web:** offer Kick beside Ban in the member and message menus ([ce58d18](https://github.com/115jon/yap/commit/ce58d1849dfa39876b976a498092f91f90112705))


### Bug Fixes

* **native:** a second click on a popup's button closes it ([#524](https://github.com/115jon/yap/issues/524)) ([5c0cb5f](https://github.com/115jon/yap/commit/5c0cb5fcbd07fc4e82c4c18cc80fcae93343e445))
* **native:** holding Enter or Shift+Delete acts only once ([#523](https://github.com/115jon/yap/issues/523)) ([65e44b5](https://github.com/115jon/yap/commit/65e44b583612f50cd9c2f552f804831ab69d1b44))
* **native:** keyboard shortcuts act on the message whose button has the focus ([#521](https://github.com/115jon/yap/issues/521)) ([b050266](https://github.com/115jon/yap/commit/b05026601a1f7b246a5f0e701fe20c34af678c5f))
* **native:** watching a share ends when that share ends ([#529](https://github.com/115jon/yap/issues/529)) ([1f845a3](https://github.com/115jon/yap/commit/1f845a3c3dd885ce0977d209249c8f4b28db0beb))
* **voice:** 🐛 published tracks must carry the publisher's own id ([#520](https://github.com/115jon/yap/issues/520)) ([e9938d3](https://github.com/115jon/yap/commit/e9938d36ba6520a4df2ef512d32b1ff2c83dd53f))
* **voice:** a watched stream stays watched after a dropped connection ([#527](https://github.com/115jon/yap/issues/527)) ([3cd2f87](https://github.com/115jon/yap/commit/3cd2f87d65fc6e90d5efedb6bb39827640bc0e07))
* **web:** a ban goes to the server its menu was opened in, also after switching servers ([ce58d18](https://github.com/115jon/yap/commit/ce58d1849dfa39876b976a498092f91f90112705))
* **web:** the app fills the window again instead of growing with its content ([#526](https://github.com/115jon/yap/issues/526)) ([74dd201](https://github.com/115jon/yap/commit/74dd201d739a0d2ab13cc3a207cb0ff5d7ba432f))

## [4.12.1](https://github.com/115jon/yap/compare/v4.12.0...v4.12.1) (2026-12-22)


### Bug Fixes

* **chat:** 🐛 allow only the author to edit a message ([#505](https://github.com/115jon/yap/issues/505)) ([2fb56e3](https://github.com/115jon/yap/commit/2fb56e34351f0fae10a4fb7b34fdfef2bc3e896d))
* **native:** clean up when Windows signs out or shuts down ([#518](https://github.com/115jon/yap/issues/518)) ([395c6d4](https://github.com/115jon/yap/commit/395c6d4a9f25b61757a96845ba92edf05f2e412f))
* **native:** connection timeouts, stale toasts, beta packages and calls in lost servers ([#514](https://github.com/115jon/yap/issues/514)) ([a6adbeb](https://github.com/115jon/yap/commit/a6adbeb0b71118f63f831f10102b630acb5ca20b))
* **native:** kick, ban and channel permission edits follow the server's rules ([#516](https://github.com/115jon/yap/issues/516)) ([03bcd23](https://github.com/115jon/yap/commit/03bcd23963e613a28780d4f19313b321df035eac))
* **native:** stop popup triggers reopening on release ([#511](https://github.com/115jon/yap/issues/511)) ([5718e0f](https://github.com/115jon/yap/commit/5718e0f8e71c63a6820b7cc597f76b1c315985d3))
* **server:** apply channel access to channel events and uploads ([#510](https://github.com/115jon/yap/issues/510)) ([417ff91](https://github.com/115jon/yap/commit/417ff91c86f975c23780cc4107384498e01deaa9))
* **server:** enforce role order for roles, kicks and bans ([#508](https://github.com/115jon/yap/issues/508)) ([316e215](https://github.com/115jon/yap/commit/316e215c20522abddc756780d3aab670bf09d93d))
* **server:** limit what a channel permission override may change ([#512](https://github.com/115jon/yap/issues/512)) ([1c0041d](https://github.com/115jon/yap/commit/1c0041dbd598f3b9ccaba98984c84c19a2e98da2))
* **voice:** losing a server ends your call there ([#515](https://github.com/115jon/yap/issues/515)) ([76e5d33](https://github.com/115jon/yap/commit/76e5d331cd594799c0ef0ff806a1ff27eafd57ae))
* **web:** 🐛 keep a call elsewhere when you lose a server ([#506](https://github.com/115jon/yap/issues/506)) ([97a56e4](https://github.com/115jon/yap/commit/97a56e476e9d05effb481b2fd6f5f9e8f174184a))
* **web:** clean up the same way however you lose a server ([#509](https://github.com/115jon/yap/issues/509)) ([8be7173](https://github.com/115jon/yap/commit/8be717353bd3653cd12fa1c88ef3143b9f03f6b4))
* **web:** offer kick and ban only where the server allows them ([#513](https://github.com/115jon/yap/issues/513)) ([691968a](https://github.com/115jon/yap/commit/691968aa12e620e1dc5055a80073d4611d1fd977))

## [4.12.0](https://github.com/115jon/yap/compare/v4.11.0...v4.12.0) (2026-12-21)


### Features

* **server:** ✨ turn on voice join pushes in prod ([#501](https://github.com/115jon/yap/issues/501)) ([90f1fa6](https://github.com/115jon/yap/commit/90f1fa630718e73da3131dbca5d5948ae83b164f))


### Bug Fixes

* **native:** let the account row toggle its popout again ([#504](https://github.com/115jon/yap/issues/504)) ([e92c1bd](https://github.com/115jon/yap/commit/e92c1bda21256b8cf54ae485f051342c956b9c56))
* **server:** 🐛 turn on voice join pushes in the deployed prod config ([#503](https://github.com/115jon/yap/issues/503)) ([367af5c](https://github.com/115jon/yap/commit/367af5cf03bd0cf07a062e6ae3c1300966a954af))

## [4.11.0](https://github.com/115jon/yap/compare/v4.10.2...v4.11.0) (2026-12-21)


### Features

* **native:** notify on Android when people join a voice channel ([#500](https://github.com/115jon/yap/issues/500)) ([9e676a7](https://github.com/115jon/yap/commit/9e676a7cdc95ca0e2ceae46e7003ec2b19546539))
* **native:** show a card or a Windows toast when someone joins a voice channel ([#499](https://github.com/115jon/yap/issues/499)) ([c058207](https://github.com/115jon/yap/commit/c0582070addb3298a3057b244af59042369c3a45))
* **server:** push when someone joins a voice channel, behind a flag ([#498](https://github.com/115jon/yap/issues/498)) ([8804ffc](https://github.com/115jon/yap/commit/8804ffc6baa120cbe42337f1c32b6d8bd74a089b))
* **web:** show a card when someone joins a voice channel ([#497](https://github.com/115jon/yap/issues/497)) ([776fc65](https://github.com/115jon/yap/commit/776fc659ca9410e12c33f9f8991c3c0e952d2dfa))


### Bug Fixes

* **native:** account panel pointer cursors, avatar opens profile, legible keys over nameplates ([#494](https://github.com/115jon/yap/issues/494)) ([f720668](https://github.com/115jon/yap/commit/f7206688487971deee5290f4f4b0c834768834e3))
* **shop:** stop worker catalog fetches and show catalog freshness in admin ([#493](https://github.com/115jon/yap/issues/493)) ([5982877](https://github.com/115jon/yap/commit/5982877f73a13b5f7c1d822a8095bb1313095695))
* **web:** keep the account row's keys and identity text legible over a nameplate ([#496](https://github.com/115jon/yap/issues/496)) ([21f6dcc](https://github.com/115jon/yap/commit/21f6dcc4a12e0d777af5b2fbcdc707103a1a51af))

## [4.10.2](https://github.com/115jon/yap/compare/v4.10.1...v4.10.2) (2026-12-19)


### Bug Fixes

* **deps:** 🐛 move the other rust lockfiles off yanked serde ([#489](https://github.com/115jon/yap/issues/489)) ([5be373a](https://github.com/115jon/yap/commit/5be373a5b1e7c75ac6c87461096010d1bec4e27e))
* **realtime:** keep standby sockets out of presence; warm the busiest voice channel ([#492](https://github.com/115jon/yap/issues/492)) ([4e6d1d4](https://github.com/115jon/yap/commit/4e6d1d465ee12e079dc11930815f5abf5b1b589f))


### Performance Improvements

* **voice:** ⚡️ keep the idle standby alive with short silence pulses ([#491](https://github.com/115jon/yap/issues/491)) ([9953548](https://github.com/115jon/yap/commit/9953548d33b5aecfa41e6295fe71fc74f49b7d99))
* **web:** ⚡️ prefetch the voice view at idle when voice exists ([#485](https://github.com/115jon/yap/issues/485)) ([221417c](https://github.com/115jon/yap/commit/221417c58f046e5e0a16950a5c8d85b8c1c01e68))

## [4.10.1](https://github.com/115jon/yap/compare/v4.10.0...v4.10.1) (2026-12-18)


### Bug Fixes

* **deps:** 🐛 update serde crates past yanked and vulnerable versions ([#486](https://github.com/115jon/yap/issues/486)) ([4395e23](https://github.com/115jon/yap/commit/4395e23fbe63a6bcb4447488d412ee6588965ea8))

## [4.10.0](https://github.com/115jon/yap/compare/v4.9.0...v4.10.0) (2026-12-18)


### Features

* **auth:** ✨ send app jwts from the web client ([#443](https://github.com/115jon/yap/issues/443)) ([029f29e](https://github.com/115jon/yap/commit/029f29e8e826b52ee72d07791ffe5d2be47e6200))
* **auth:** ✨ verify kova app tokens locally in prod ([#438](https://github.com/115jon/yap/issues/438)) ([30b3715](https://github.com/115jon/yap/commit/30b3715dfdfbe07ea3b54a4f58fb793c4d5fb5fd))
* **auth:** verify Kova app tokens locally behind a flag ([#428](https://github.com/115jon/yap/issues/428)) ([0097897](https://github.com/115jon/yap/commit/0097897917df0d9b4c7883d3293e804d70917444))
* **native:** navigate the channel tree and call menus from the keyboard ([#414](https://github.com/115jon/yap/issues/414)) ([6ce46d7](https://github.com/115jon/yap/commit/6ce46d7fbf899dc57eda8ad94a300b51bac1bf0b))
* **native:** send app jwts by default ([#447](https://github.com/115jon/yap/issues/447)) ([2cd6b57](https://github.com/115jon/yap/commit/2cd6b578be0cca23c4da9cb2c9167a9c6156ade1))
* **realtime:** time the socket connect inside the room ([#434](https://github.com/115jon/yap/issues/434)) ([6eba5c4](https://github.com/115jon/yap/commit/6eba5c4dd7e60db377bef58956478bf7f34a7ed6))
* **search:** ✨ log which d1 instance answers sampled searches ([#449](https://github.com/115jon/yap/issues/449)) ([fdeb3fd](https://github.com/115jon/yap/commit/fdeb3fd15fc4e73c21f335c120902bae31fd6998))
* **search:** search message text through a Postgres index behind a flag ([#431](https://github.com/115jon/yap/issues/431)) ([3dcb706](https://github.com/115jon/yap/commit/3dcb706fe473778af6d8b2c112ce0568a0c954b4))


### Bug Fixes

* **auth:** 🐛 answer kova's test webhook delivery with 2xx ([#436](https://github.com/115jon/yap/issues/436)) ([c9091ac](https://github.com/115jon/yap/commit/c9091ac95e4c3fec77e7c44b0b5a31c44fa660b8))
* **auth:** close a signed-out session's chat sockets at once ([#464](https://github.com/115jon/yap/issues/464)) ([9a731a7](https://github.com/115jon/yap/commit/9a731a7a73a27e951cfdee96eaa739f1daf9e7ab))
* **auth:** refuse a signed-out session everywhere within seconds ([#467](https://github.com/115jon/yap/issues/467)) ([68346ef](https://github.com/115jon/yap/commit/68346efa9a15b18dc791a49ea95dfc19ab4431f1))
* **realtime:** 🐛 answer a client's close even when it carries no status ([#465](https://github.com/115jon/yap/issues/465)) ([de48a21](https://github.com/115jon/yap/commit/de48a2164c6fed64756ecb62cf0cc5a07f8d8c9f))
* **realtime:** 🐛 name the upgrade isolate and object boot timings apart ([#450](https://github.com/115jon/yap/issues/450)) ([5b53765](https://github.com/115jon/yap/commit/5b537657953cec641c202740010df612adfef5c8))
* **server:** 🐛 only return read states for channels the user can see ([#435](https://github.com/115jon/yap/issues/435)) ([902daa0](https://github.com/115jon/yap/commit/902daa08fef2fe7e144f8969f0b90ea6e3ca6541))
* **server:** answer replayable early-data requests with 425 ([#432](https://github.com/115jon/yap/issues/432)) ([7342939](https://github.com/115jon/yap/commit/73429396133c75214f9a229d6ed8a2cb7e06df5c))
* **server:** keep route Server-Timing and time the socket upgrade ([#429](https://github.com/115jon/yap/issues/429)) ([9ba5023](https://github.com/115jon/yap/commit/9ba50235e09d673738075e9f31ab48f6bf7977d0))
* **server:** take the egress proxy URL from configuration only ([#474](https://github.com/115jon/yap/issues/474)) ([0ac4e8a](https://github.com/115jon/yap/commit/0ac4e8a6b2f969fb845ded63a99d99c6432307f5))
* **web:** 🐛 blame another device only when the sign-out says so ([#466](https://github.com/115jon/yap/issues/466)) ([c3237d6](https://github.com/115jon/yap/commit/c3237d659c26ffa0feb43faeb019617f04116c69))
* **web:** 🐛 keep the chat socket alive when the chat layout remounts ([#462](https://github.com/115jon/yap/issues/462)) ([3e5ae24](https://github.com/115jon/yap/commit/3e5ae2409b7aa0c6fdb54b679845dc7f3b41154a))
* **web:** 🐛 never call a sign-out an expired session; reload on a user switch ([#470](https://github.com/115jon/yap/issues/470)) ([26e0c25](https://github.com/115jon/yap/commit/26e0c25662b0fcee3c075843340e9dd41b890b50))
* **web:** 🐛 never leave a deferred /chat load on the splash ([#457](https://github.com/115jon/yap/issues/457)) ([2c6e72a](https://github.com/115jon/yap/commit/2c6e72a6a8dceabf2d9526d84d4c9f6c296115f6))
* **web:** a sign-out clears every tab, and a switched-out account's session ends ([#477](https://github.com/115jon/yap/issues/477)) ([e4d79bc](https://github.com/115jon/yap/commit/e4d79bcd8c5c922f60a8af333691a05aa1faf1c9))
* **web:** keep the chat socket when the user id briefly goes missing ([#463](https://github.com/115jon/yap/issues/463)) ([5d50b09](https://github.com/115jon/yap/commit/5d50b092eb101ddcf2277dd756b95d3c3badcde8))
* **web:** one auth record so sign-out sticks across tabs and work never crosses accounts ([#475](https://github.com/115jon/yap/issues/475)) ([2b86a19](https://github.com/115jon/yap/commit/2b86a195fac6607a8db902d111e77d2719096665))
* **web:** recover from a deploy without dropping a voice call ([#472](https://github.com/115jon/yap/issues/472)) ([1b3866e](https://github.com/115jon/yap/commit/1b3866e61979a586ece89ae940aac25570f3d048))
* **web:** recover when the client entry never runs after a deploy ([#461](https://github.com/115jon/yap/issues/461)) ([1fb2e15](https://github.com/115jon/yap/commit/1fb2e15a204efc301529e464ecbd3c3821fd3612))
* **web:** reload once when a lazy chunk fails to load ([#459](https://github.com/115jon/yap/issues/459)) ([3321cc2](https://github.com/115jon/yap/commit/3321cc2ba3217c894653d827ced3004dc79d0a01))
* **web:** stop redirecting a bare /sign-in to ?auth_failed=false ([#476](https://github.com/115jon/yap/issues/476)) ([f537e44](https://github.com/115jon/yap/commit/f537e4404a92a8fb8178f01ac88a01ce25aaea1b))


### Performance Improvements

* **auth:** ⚡️ cap the kv backstop wait on a liveness miss ([#468](https://github.com/115jon/yap/issues/468)) ([6a64ced](https://github.com/115jon/yap/commit/6a64ced5e1b88030d967d92f4d37bf00b336a178))
* cache kova sessions, batch d1 reads and boot natives from one request ([#418](https://github.com/115jon/yap/issues/418)) ([78358ba](https://github.com/115jon/yap/commit/78358ba0f489ed1643a5d1e02587ecb95183b5d5))
* **native:** ask for the gateway ticket alongside me on a cold launch ([#440](https://github.com/115jon/yap/issues/440)) ([8c4283f](https://github.com/115jon/yap/commit/8c4283f74e93350bf61fed334c47a68b9d54ad7e))
* **native:** connect realtime sockets through the gateway worker ([#445](https://github.com/115jon/yap/issues/445)) ([74413f5](https://github.com/115jon/yap/commit/74413f576518da5467abf2bcea6f51671fce42ca))
* **realtime:** connect web sockets through the gateway worker ([#444](https://github.com/115jon/yap/issues/444)) ([0b3ec2e](https://github.com/115jon/yap/commit/0b3ec2e78dc71f41d065e7d1e40075729a9bc09b))
* **realtime:** take websocket upgrades in a small gateway worker ([#439](https://github.com/115jon/yap/issues/439)) ([f9f3a1c](https://github.com/115jon/yap/commit/f9f3a1cd2f73bbaecc5a4bc8146799b03f2135ea))
* **search:** ⚡️ read server search from d1 replicas when they exist ([#446](https://github.com/115jon/yap/issues/446)) ([d3c7efc](https://github.com/115jon/yap/commit/d3c7efce28f020c24e322710825c332bec26a45c))
* **search:** answer server search in two D1 round trips ([#441](https://github.com/115jon/yap/issues/441)) ([e50877c](https://github.com/115jon/yap/commit/e50877c9bc62ac3c17ae112ae364493ed2b55086))
* **server:** keep client-only UI out of the Worker bundle ([#430](https://github.com/115jon/yap/issues/430)) ([bfbb376](https://github.com/115jon/yap/commit/bfbb376c2a7d51b1726c5bb4c6e6536ba8cc9afd))
* **server:** read bootstrap in two round trips and history in one ([#427](https://github.com/115jon/yap/issues/427)) ([3a2468d](https://github.com/115jon/yap/commit/3a2468db406c0174a2169a3a577f2b68506e9c21))
* **server:** read server lists, channels and members from D1 instead of KV ([#424](https://github.com/115jon/yap/issues/424)) ([cb48491](https://github.com/115jon/yap/commit/cb48491cb008440822b25ffcd2a157fe5568a1fe))
* **server:** send a message in one database round trip ([#426](https://github.com/115jon/yap/issues/426)) ([f71b164](https://github.com/115jon/yap/commit/f71b1642452aac95783bf5828523fc1bebcf3574))
* **web:** ⚡️ preload the chat route's chunks from the first response ([#451](https://github.com/115jon/yap/issues/451)) ([c2cf536](https://github.com/115jon/yap/commit/c2cf536376b84537f9e31bcead63458c42467981))
* **web:** ⚡️ start the media grant while the client boots on /chat ([#469](https://github.com/115jon/yap/issues/469)) ([1639e8b](https://github.com/115jon/yap/commit/1639e8bd587d008cbb09a4b0a8c998c3a35dc095))
* **web:** fetch the standby host as a voice row is pointed at ([#482](https://github.com/115jon/yap/issues/482)) ([a6fe796](https://github.com/115jon/yap/commit/a6fe7964f44da24ac5ffcae48b6dc50bcb141d26))
* **web:** load emoji data after the first render ([#456](https://github.com/115jon/yap/issues/456)) ([bc6e293](https://github.com/115jon/yap/commit/bc6e2938959ea2a934408896d3d4482e14664689))
* **web:** load react-dom with the client entry ([#453](https://github.com/115jon/yap/issues/453)) ([efd8b00](https://github.com/115jon/yap/commit/efd8b00e83e8a5af977399bef3a4a129b28a3ec0))
* **web:** load the chat app from one bootstrap request ([#448](https://github.com/115jon/yap/issues/448)) ([c0234c2](https://github.com/115jon/yap/commit/c0234c2ca9df5b837ce0179d983e4c29248c69fd))
* **web:** make the signed-in chat page interactive sooner on phones ([#471](https://github.com/115jon/yap/issues/471)) ([0a34fc8](https://github.com/115jon/yap/commit/0a34fc88fbfc24db19e2bf2572e0ccb4ff14e7dc))
* **web:** mark the sfu round trips and first audio of a voice join ([#481](https://github.com/115jon/yap/issues/481)) ([2ca4f40](https://github.com/115jon/yap/commit/2ca4f40a91deceb32719e175aff53941a969856f))
* **web:** open /chat without a sign-in round trip for token sessions ([#452](https://github.com/115jon/yap/issues/452)) ([10b9e3f](https://github.com/115jon/yap/commit/10b9e3f71244dde8b5b112adf35e897fd292ad75))
* **web:** promote a warm voice standby on the row's completed click ([#484](https://github.com/115jon/yap/issues/484)) ([6e02b50](https://github.com/115jon/yap/commit/6e02b502703b11455055dc2bc81ae6a2ff57ff25))
* **web:** seed the chat store from the bootstrap in one update ([#454](https://github.com/115jon/yap/issues/454)) ([45fe538](https://github.com/115jon/yap/commit/45fe538ab577fdb62b4a0523339a9f0c7c2d3efe))


### Reverts

* **dev:** ⏪ load react-dom after the client entry again ([#455](https://github.com/115jon/yap/issues/455)) ([efe7a3d](https://github.com/115jon/yap/commit/efe7a3d94f6c0c0448ca06bfd2b87c8f11fd0364))

## [4.9.0](https://github.com/115jon/yap/compare/v4.8.2...v4.9.0) (2026-12-03)


### Features

* **native:** add call layouts behind a more options key ([#413](https://github.com/115jon/yap/issues/413)) ([5da0898](https://github.com/115jon/yap/commit/5da0898ac48a7849d0717f26b8f72b0247c4fb43))
* **native:** keep menu toggles open and open profiles from sidebar voice rows ([#411](https://github.com/115jon/yap/issues/411)) ([84e8241](https://github.com/115jon/yap/commit/84e82411fc358ad3c9a660fb77aff538b39202db))

## [4.8.2](https://github.com/115jon/yap/compare/v4.8.1...v4.8.2) (2026-12-03)


### Bug Fixes

* **native:** 🐛 move off the yanked pin-project-lite ([#408](https://github.com/115jon/yap/issues/408)) ([8d68215](https://github.com/115jon/yap/commit/8d68215fb2922faa444d1f843b9bcb842a6f04d8))

## [4.8.1](https://github.com/115jon/yap/compare/v4.8.0...v4.8.1) (2026-12-03)


### Bug Fixes

* **native:** fix three phone issues found in the e2e pass ([#405](https://github.com/115jon/yap/issues/405)) ([93218f9](https://github.com/115jon/yap/commit/93218f9f55e4d58d28c6da13b0ef3fef8e7701cf))

## [4.8.0](https://github.com/115jon/yap/compare/v4.7.0...v4.8.0) (2026-11-30)


### Features

* **native:** drag the media sheet from the video itself and play media tab videos in one tap ([61ceddf](https://github.com/115jon/yap/commit/61ceddfaf8250bd9ced2d20a3ec1d09ce6bd1bed))
* **native:** swipe embed carousels and open photos on a profile board ([61ceddf](https://github.com/115jon/yap/commit/61ceddfaf8250bd9ced2d20a3ec1d09ce6bd1bed))


### Bug Fixes

* **native:** keep call page text off the video and give the channel name the header's room ([61ceddf](https://github.com/115jon/yap/commit/61ceddfaf8250bd9ced2d20a3ec1d09ce6bd1bed))

## [4.7.0](https://github.com/115jon/yap/compare/v4.6.2...v4.7.0) (2026-11-30)


### Features

* **native:** make mobile sheets and drawers follow the finger ([#396](https://github.com/115jon/yap/issues/396)) ([9e1c473](https://github.com/115jon/yap/commit/9e1c473fe1bea400faf621ff2735a41d53e0605f))
* **native:** replace loading text with dithered skeletons ([#397](https://github.com/115jon/yap/issues/397)) ([1399b6d](https://github.com/115jon/yap/commit/1399b6dc1e8ef160c7d6bc5c8499b511138391b3))


### Bug Fixes

* **embeds:** hedge social embeds across more sources ([#387](https://github.com/115jon/yap/issues/387)) ([cf4a406](https://github.com/115jon/yap/commit/cf4a406e1f759f85ef4366b84b37e260234e94be))

## [4.6.2](https://github.com/115jon/yap/compare/v4.6.1...v4.6.2) (2026-11-29)


### Bug Fixes

* **native:** 🐛 update url for RUSTSEC-2026-0592 ([#393](https://github.com/115jon/yap/issues/393)) ([5f0a691](https://github.com/115jon/yap/commit/5f0a6911728e822471d3c73b7379d80c8f04940d))

## [4.6.1](https://github.com/115jon/yap/compare/v4.6.0...v4.6.1) (2026-11-29)


### Bug Fixes

* **native:** 🐛 keep profiles and roles on screen when reopened ([#388](https://github.com/115jon/yap/issues/388)) ([769b071](https://github.com/115jon/yap/commit/769b071bdd88a580d9f6df7be2c5f8b14394f134))
* **native:** fix settings back, presence rows and call avatars ([#392](https://github.com/115jon/yap/issues/392)) ([9200d91](https://github.com/115jon/yap/commit/9200d914d424d1b305b3643808f86f618c6d8bbe))

## [4.6.0](https://github.com/115jon/yap/compare/v4.5.0...v4.6.0) (2026-11-17)


### Features

* **native:** add channel media, links and files to the phone ([#375](https://github.com/115jon/yap/issues/375)) ([b4dab2e](https://github.com/115jon/yap/commit/b4dab2e55c57e3dd19d19805b83646ee1cecbe92))
* **native:** import custom ui sounds on the phone ([#382](https://github.com/115jon/yap/issues/382)) ([f8df383](https://github.com/115jon/yap/commit/f8df383e8d133175c1f466e43ac6999d4b6734ee))
* **native:** move people between voice channels and set the channel status on the phone ([#378](https://github.com/115jon/yap/issues/378)) ([c4f94ac](https://github.com/115jon/yap/commit/c4f94acfa116fb7aa65c361d42ab43993d736620))
* **native:** set join and leave sounds on the phone ([#376](https://github.com/115jon/yap/issues/376)) ([c459055](https://github.com/115jon/yap/commit/c4590550b97ea258c7ad49f54a73fc1a2ac3b68f))
* **native:** show sign-in methods, change the username and manage shared links on the phone ([#380](https://github.com/115jon/yap/issues/380)) ([f57a7d0](https://github.com/115jon/yap/commit/f57a7d0cdbc7ba154e279e25dea6c38f6407afff))
* **native:** show the server audit log on the phone, with type and member filters and older pages ([#373](https://github.com/115jon/yap/issues/373)) ([cb70af2](https://github.com/115jon/yap/commit/cb70af2c1d147e4e4bb7d55d4a9afb8dd14a7748))
* **native:** start and join guest meeting rooms on the desktop ([#379](https://github.com/115jon/yap/issues/379)) ([aee5810](https://github.com/115jon/yap/commit/aee581070059d7f105a41ac4c37714df61f9a611))

## [4.5.0](https://github.com/115jon/yap/compare/v4.4.1...v4.5.0) (2026-11-16)


### Features

* **api:** ✨ let the native apps link steam through the system browser ([#363](https://github.com/115jon/yap/issues/363)) ([06f601b](https://github.com/115jon/yap/commit/06f601b94595f44e331908a397dbde4d2dc4a074))


### Bug Fixes

* **api:** let a browser load a native app's steam begin url twice ([#366](https://github.com/115jon/yap/issues/366)) ([7bbb859](https://github.com/115jon/yap/commit/7bbb859e503b12586fd369e3584bf08bbb7faf69))

## [4.4.1](https://github.com/115jon/yap/compare/v4.4.0...v4.4.1) (2026-11-16)


### Bug Fixes

* **ui:** darken the light danger ink to pass WCAG AA ([#354](https://github.com/115jon/yap/issues/354)) ([a899511](https://github.com/115jon/yap/commit/a899511c41221b55ee41928ff20f2b36b770477a))
* **web:** 🐛 keep share my activity after the account loads ([#360](https://github.com/115jon/yap/issues/360)) ([8eb2fd7](https://github.com/115jon/yap/commit/8eb2fd7a71cd244d7e47482f98bc4376927c526a))

## [4.4.0](https://github.com/115jon/yap/compare/v4.3.2...v4.4.0) (2026-11-15)


### Features

* **notifications:** message pushes carry ids only; android fetches the text ([#345](https://github.com/115jon/yap/issues/345)) ([ae092be](https://github.com/115jon/yap/commit/ae092beac335cfe67dbfdb1714c9344f9bf430c3))

## [4.3.2](https://github.com/115jon/yap/compare/v4.3.1...v4.3.2) (2026-11-15)


### Bug Fixes

* **native:** 🐛 draw the yap name effects on the phone ([108042b](https://github.com/115jon/yap/commit/108042b99f6c4f119db29f2ad257455460a98e00))

## [4.3.1](https://github.com/115jon/yap/compare/v4.3.0...v4.3.1) (2026-11-14)


### Bug Fixes

* **web:** 🐛 let public pages scroll on phones ([6733a29](https://github.com/115jon/yap/commit/6733a29729fdd1d01ddf8b9e630eb7d896c5099b))
* **web:** 🐛 open the app that asked after a device sign-in ([2139fbb](https://github.com/115jon/yap/commit/2139fbbec759fa59ca421e8be2ce77caff24a240))
* **web:** let public pages scroll on phones and open the android app after sign-in ([9586c41](https://github.com/115jon/yap/commit/9586c419e22f96a519234f49b5dfb43d4edf5d40))

## [4.3.0](https://github.com/115jon/yap/compare/v4.2.0...v4.3.0) (2026-11-14)


### Features

* **chat:** block stops direct messages and hides blocked users' messages ([e2077b0](https://github.com/115jon/yap/commit/e2077b069185f89eca2c0aac55ce10af308c23cb))


### Bug Fixes

* **api:** 🐛 end rings and dm calls when a user is blocked ([0700e91](https://github.com/115jon/yap/commit/0700e917b2ad55ae0f4ed2572469dfb38f9293c0))
* **api:** 🐛 keep a raced block when accepting a friend request ([37121e5](https://github.com/115jon/yap/commit/37121e57a58a89a3f26f9822065f373fc4db03fb))
* **api:** 🐛 refuse edits and pins in a blocked dm ([827b615](https://github.com/115jon/yap/commit/827b61558fb8a7e21d753de1828683deec4cf184))
* **api:** 🐛 refuse the dm call room across a block ([68dbedb](https://github.com/115jon/yap/commit/68dbedb0112cc5232f675b1bf0a29a1ffe88d216))
* **native:** 🐛 read block refusals by their code ([307ceb8](https://github.com/115jon/yap/commit/307ceb87cc341b5098fbc4544b2df8b715d5bf2c))

## [4.2.0](https://github.com/115jon/yap/compare/v4.1.5...v4.2.0) (2026-11-14)


### Features

* **account:** ✨ delete your account with a 30-day grace period ([1dc660a](https://github.com/115jon/yap/commit/1dc660aaafd62bbcc8cc6819ec25b41c6451752d))
* **account:** delete your account with a 30-day grace period ([53cc511](https://github.com/115jon/yap/commit/53cc511d3c7ad30c2eaffe185e7ec59f80739328))
* **native:** ✨ delete your account from settings ([b64b7e4](https://github.com/115jon/yap/commit/b64b7e4282ef1032a4661f9f6a037243b8ce3c91))


### Bug Fixes

* **account:** 🐛 keep bans and blocks against a purged account ([046dd7b](https://github.com/115jon/yap/commit/046dd7b6eee2268ca6933f0c2dbbb74da6409943))
* **account:** 🐛 say delete the server first, not transfer it ([acf4261](https://github.com/115jon/yap/commit/acf4261fbe9c6857378691cb5fbcde570db460a1))
* **api:** 🐛 refuse media caps while the account awaits deletion ([9442969](https://github.com/115jon/yap/commit/9442969d0ccaf0f542200216b2a108683fdaeba4))
* **api:** 🐛 refuse the media proxy while the account awaits deletion ([872ec5a](https://github.com/115jon/yap/commit/872ec5a08d1fb428c9ad284645a8fb8e5ce5b3d2))
* **native:** 🐛 ship third-party licence texts with the apps ([c4118f6](https://github.com/115jon/yap/commit/c4118f66703bd658c8235a63b1f2f1c0df3d6b78))
* **native:** 🐛 show mark as sensitive only on images and videos ([241f069](https://github.com/115jon/yap/commit/241f0695bf8a2df178d22f548f6c974d6b2455b5))
* **native:** ship third-party licence texts with the apps ([925573e](https://github.com/115jon/yap/commit/925573e7e964c5afcfe1e21a00c62ee6cb69ab8a))

## [4.1.5](https://github.com/115jon/yap/compare/v4.1.4...v4.1.5) (2026-11-14)


### Bug Fixes

* **api:** route third-party media through a signed media proxy ([01e1d39](https://github.com/115jon/yap/commit/01e1d3994ea8389954a950601b2fe862e56f29b3))

## [4.1.4](https://github.com/115jon/yap/compare/v4.1.3...v4.1.4) (2026-11-13)


### Bug Fixes

* **desktop-native:** 🐛 keep the custom status a profile save sets ([6118a3f](https://github.com/115jon/yap/commit/6118a3f4b7b32d5aee56f9199c6695c5c6040678))

## [4.1.3](https://github.com/115jon/yap/compare/v4.1.2...v4.1.3) (2026-11-13)


### Bug Fixes

* **api:** 🐛 zero padding boxes instead of refusing the video ([1f47933](https://github.com/115jon/yap/commit/1f47933c07a3ed5c9716ff5829defb470511d7dd))
* **api:** close privacy audit quick wins ([ea06ded](https://github.com/115jon/yap/commit/ea06ded357ca086221780a6bcf8ad5b76b9d1158))
* **api:** uploads no longer keep location and camera metadata ([cf3c92d](https://github.com/115jon/yap/commit/cf3c92dfcc1738cfa4a4556c4439c10b661ffd0c))

## [4.1.2](https://github.com/115jon/yap/compare/v4.1.1...v4.1.2) (2026-11-13)


### Bug Fixes

* **api:** 🐛 stop putting the session token in media urls ([94c4147](https://github.com/115jon/yap/commit/94c4147eab6d4f56c8b2aa0b4cd3a032bb0d5446))
* **api:** stop putting the session token in media urls ([b7fa98b](https://github.com/115jon/yap/commit/b7fa98b37c2ef1f18f3a3e523efad00999c0dd2f))
* **chat:** 🐛 copy and open media links without credentials ([7e3e1d6](https://github.com/115jon/yap/commit/7e3e1d6488036298e67c318805fe215ced152696))

## [4.1.1](https://github.com/115jon/yap/compare/v4.1.0...v4.1.1) (2026-11-13)


### Bug Fixes

* **api:** 🐛 ask klipy for webp gif picker thumbs ([df69e37](https://github.com/115jon/yap/commit/df69e37051f1560af989acfc403cd035da612eef))
* **api:** 🐛 ask tenor for tinywebp gif picker thumbs ([e2b256d](https://github.com/115jon/yap/commit/e2b256ded4b66f7c58dcbb19167cf6a400e06c74))
* **api:** 🐛 rank a sizeless gif thumb by its area ([9198010](https://github.com/115jon/yap/commit/919801067f513d5ceff14d5df84628f876a8937f))
* **api:** 🐛 send a small picture for each gif picker tile ([645fb24](https://github.com/115jon/yap/commit/645fb2440f8fe45d7835c9dd1426b19001f9672a))
* **api:** gif and sticker picker tiles load small thumbnails, not the sent file ([2c15627](https://github.com/115jon/yap/commit/2c15627a6ab629c142c7b1d1c80a83705f7f16fb))
* **desktop-native:** 🐛 show gif picker tiles from the small thumb ([a22a7e2](https://github.com/115jon/yap/commit/a22a7e292510c9bff3393c6d1ecc70e5e7c976ae))
* **mobile:** 🐛 draw gif picker tiles from the small thumb ([da1bb54](https://github.com/115jon/yap/commit/da1bb54449a5821fead0b340cc3a95d49ddf55d7))

## [4.1.0](https://github.com/115jon/yap/compare/v4.0.3...v4.1.0) (2026-11-13)


### Features

* **desktop-native:** gifs and stickers in the phone composer, save image ([c62b94d](https://github.com/115jon/yap/commit/c62b94dec85b9acda3f1bd3064acab30744488b3))
* **desktop-native:** share and open server invites in the android app ([3d20e13](https://github.com/115jon/yap/commit/3d20e132069d8544122f438f1c9e2b471d49baad))


### Bug Fixes

* **calls:** 🐛 forget a call start lost with its socket ([997e3ff](https://github.com/115jon/yap/commit/997e3ff9ea6e154f5b1cac3dd6c991cbeb7570a6))
* **calls:** 🐛 join a dm call only in the tab that answered it ([38b520a](https://github.com/115jon/yap/commit/38b520a99712383ae124e3348aa6f0ac3120026c))
* **calls:** 🐛 keep a call start until the resume replays its ring ([a911856](https://github.com/115jon/yap/commit/a911856dbd92be8030f994ae74a02a33db9a4b42))
* **calls:** only the device that answered a DM call joins it ([80d0a70](https://github.com/115jon/yap/commit/80d0a708654d56c8720c69a3ce5cc1904965f833))
* **desktop-native:** 🐛 forget a dm call start that never rang ([fde4582](https://github.com/115jon/yap/commit/fde4582aa69e75c5a78c494f2b20b088f3d0faef))
* **desktop-native:** 🐛 join a dm call only on the device that answered ([ef9e46f](https://github.com/115jon/yap/commit/ef9e46fc78844c9715ba200785c1d493687ea977))
* **desktop-native:** 🐛 keep a dm call start until the resume replays ([0ca9856](https://github.com/115jon/yap/commit/0ca9856f66d4ba926d6189fba2d84b4a4cb411c8))

## [4.0.3](https://github.com/115jon/yap/compare/v4.0.2...v4.0.3) (2026-11-12)


### Bug Fixes

* **desktop-native:** 🐛 keep the top row in place as older messages load ([edf1484](https://github.com/115jon/yap/commit/edf14844a78e6cb2f442028d5614c05c2e891169))
* **desktop-native:** 🐛 lay the list out before keeping its top row ([2336afc](https://github.com/115jon/yap/commit/2336afc72ced073c8cc774f604fd9f74ed89eef9))
* **desktop-native:** 🐛 reconnect at once when the phone app comes back ([e65225d](https://github.com/115jon/yap/commit/e65225d5eb872a6051ad59c6e1d340ec240fc07c))
* **desktop-native:** 🐛 say reconnecting when only the app is blocked ([1d71de6](https://github.com/115jon/yap/commit/1d71de672016758b7b56aa71bcb7bbac120ff9ae))
* **desktop-native:** qt android back, sheet taps, slow pan, notification taps, mark as read, refresh rate ([cc36f4a](https://github.com/115jon/yap/commit/cc36f4a593a117789239affc994f06d1a411be8b))
* **desktop-native:** qt android notification actions in the background, resume reconnect, gesture, pop-up and cutout insets ([ad4caa3](https://github.com/115jon/yap/commit/ad4caa329082968dea50c617b1d9c4b1f11b2ba3))

## [4.0.2](https://github.com/115jon/yap/compare/v4.0.1...v4.0.2) (2026-11-11)


### Bug Fixes

* **desktop-native:** 🐛 guard voice details' inbound rows on leave ([0143d7a](https://github.com/115jon/yap/commit/0143d7afb26f23b4c8498687504ff965dfa4f37a))
* **desktop-native:** 🐛 stop a refused camera pull from ending a share ([a420142](https://github.com/115jon/yap/commit/a4201429339f04fb6641a2f1caa134f4c83112cc))
* **desktop-native:** a refused camera pull no longer ends a live share ([f94719a](https://github.com/115jon/yap/commit/f94719a02b399e7b29997f6d47dfcdd06a612397))

## [4.0.1](https://github.com/115jon/yap/compare/v4.0.0...v4.0.1) (2026-11-11)


### Bug Fixes

* **api:** 🐛 list and revoke the user's sessions ([ceb43aa](https://github.com/115jon/yap/commit/ceb43aaa9578d23e1c2f4059abf144ae5916e549))
* **api:** list and revoke the user's sessions ([bf81ba6](https://github.com/115jon/yap/commit/bf81ba6f50695a0b8504e90ea72c7e811458d140))

## [4.0.0](https://github.com/115jon/yap/compare/v3.14.0...v4.0.0) (2026-11-11)


### Bug Fixes

* **desktop-native:** 🐛 create the run key when turning on autostart ([578a0ad](https://github.com/115jon/yap/commit/578a0adfe67664cadf1caa7d235170b16fb3e16c))

## [3.14.0](https://github.com/115jon/yap/compare/v3.13.0...v3.14.0) (2026-11-10)


### Features

* **admin:** ✨ add the native handoff switch and rollout ([537a394](https://github.com/115jon/yap/commit/537a39471fdaabea749fe7985e1c08c7d7d5d4d1))
* **admin:** ✨ add the site admin console as its own worker ([b4a20e5](https://github.com/115jon/yap/commit/b4a20e53e49dcd74642125a97704fa607475a785))
* **admin:** ✨ count down the catalog cooldown and refresh through query ([7f8c3df](https://github.com/115jon/yap/commit/7f8c3df51113798c21339ca6209aee2ee229f347))
* **admin:** ✨ rebuild the console as a routed single-page app ([1de8080](https://github.com/115jon/yap/commit/1de80806ea25251e531ebc8e6ea82327a677aa72))
* **admin:** add the site admin console as its own worker ([dda1c91](https://github.com/115jon/yap/commit/dda1c9128ca80ea83afdaaa18ea6e5653425e22b))
* **admin:** rebuild the console as a routed single-page app ([4251711](https://github.com/115jon/yap/commit/42517116d107e5436751da3da27cf7463aa36a3c))
* **auth:** ✨ open yap native after approving its device sign-in ([a542dae](https://github.com/115jon/yap/commit/a542dae16b29b9339baf73db46bbe555d013207b))
* **chat:** ✨ offer yap native for invites and message links ([8af7499](https://github.com/115jon/yap/commit/8af7499d151fa88293577022f5cfb967a56e1b8c))
* **chat:** open invites and Yap links in Yap Native on Windows ([0d2e083](https://github.com/115jon/yap/commit/0d2e083ed38d6622a2f3da2489245f0300aee2b4))
* **connections:** ✨ add the user_connections table ([be2fff4](https://github.com/115jon/yap/commit/be2fff48663d74c6ec63e1663ba5862a4fb8fd5d))
* **connections:** ✨ link steam accounts through openid ([2ebd228](https://github.com/115jon/yap/commit/2ebd228ab1ae7634b8096ae1aee534c5038109a7))
* **connections:** link Steam and show connections on profiles ([edb44e8](https://github.com/115jon/yap/commit/edb44e8f28b4ce27670d3a722e2caa37e8369217))
* **deadlock:** ✨ fetch deadlock career stats on the server ([03e3c21](https://github.com/115jon/yap/commit/03e3c218bfceda3216995576795a8a51e45c6abd))
* **desktop-native:** ✨ accept v4 and later releases in the updater ([9e266fa](https://github.com/115jon/yap/commit/9e266fa1b732700ec7f0013f013eb3258d4bbc08))
* **desktop-native:** ✨ add a threads tab and thread reply actions ([aaf90e2](https://github.com/115jon/yap/commit/aaf90e2d74c2213e45da6c98fd1bfbc9ed9d58a3))
* **desktop-native:** ✨ add board state, editor and guestbook logic ([bdafdd1](https://github.com/115jon/yap/commit/bdafdd1e4eb35233a384bd1449313c3ebae8dbde))
* **desktop-native:** ✨ add dm calls and voice recovery ([408c34f](https://github.com/115jon/yap/commit/408c34f13777a424f2003ee858bbd6ad3598994b))
* **desktop-native:** ✨ add global hotkeys and push to talk ([23d8247](https://github.com/115jon/yap/commit/23d8247e0af163a009d4496bcafcca19f06e9986))
* **desktop-native:** ✨ add hardware share encode and camera backgrounds ([f1166df](https://github.com/115jon/yap/commit/f1166df7cf9427c719dc391141c58ef41a377806))
* **desktop-native:** ✨ add inbox, quick switcher and chat extras ([e65425a](https://github.com/115jon/yap/commit/e65425ab6a3cc0919ba478d12f73e8cc51cb7fea))
* **desktop-native:** ✨ add named profiles for side-by-side runs ([b7cba72](https://github.com/115jon/yap/commit/b7cba728a0c703302dfedba6f2d51b2ee795a753))
* **desktop-native:** ✨ add plans, badges, yap loud and chunked uploads ([ec6552e](https://github.com/115jon/yap/commit/ec6552ee6e31b5b1328d2e7f1287c3841d7c8db8))
* **desktop-native:** ✨ add rnnoise, spatial audio and a working quit ([6dae4cc](https://github.com/115jon/yap/commit/6dae4cc8b131dbcce678965529a242e84530fefd))
* **desktop-native:** ✨ add server and channel settings ([11abeb5](https://github.com/115jon/yap/commit/11abeb588de00326866aff973509aa880ffe4e4d))
* **desktop-native:** ✨ add soundboard and listen together extras ([431cacf](https://github.com/115jon/yap/commit/431cacf553f3658206aa1db30b25a0a0566e424b))
* **desktop-native:** ✨ add soundboard popover, error states, previews ([52d7d4b](https://github.com/115jon/yap/commit/52d7d4bbf4522241fbf17316c31eaea88715fb07))
* **desktop-native:** ✨ add soundboard, listen together and daily word ([985998b](https://github.com/115jon/yap/commit/985998b9268f02183edb61338cc48abac0bc8e46))
* **desktop-native:** ✨ add the in-app updater ([d218e77](https://github.com/115jon/yap/commit/d218e77af94ebe91e6ab22cc105178f9dee3435c))
* **desktop-native:** ✨ add the profile board protocol types ([f14ecc0](https://github.com/115jon/yap/commit/f14ecc0560019b0739c7d96fc6392e2b3bb6b091))
* **desktop-native:** ✨ add the profile modal, gif clips and room map ([6d55d15](https://github.com/115jon/yap/commit/6d55d1579d0d87e0c6d858adb9f9405c3728e017))
* **desktop-native:** ✨ add the user settings screens ([adc8a5c](https://github.com/115jon/yap/commit/adc8a5c6aae2dfc5ae1c0e5a12c64f0f68db4c21))
* **desktop-native:** ✨ add threads, pins, search, friends and invites ([35109d1](https://github.com/115jon/yap/commit/35109d12dda06940318825807ee2da1d080af956))
* **desktop-native:** ✨ add toast actions, crash dumps and game capture ([0ef93df](https://github.com/115jon/yap/commit/0ef93df82842e53a758e6f00dbbc967610f5b828))
* **desktop-native:** ✨ add voice text chat, scroll restore and styles ([86fe2e9](https://github.com/115jon/yap/commit/86fe2e9e2dcf6a1b605cd09f8c300f799cf763c2))
* **desktop-native:** ✨ brand the installer splash like the app ([612a464](https://github.com/115jon/yap/commit/612a4645c2ba0658995d4eb2ba34d45900c290b3))
* **desktop-native:** ✨ carry a deadlock live state in game activity ([2f6f89d](https://github.com/115jon/yap/commit/2f6f89d2f2ace7032d44705193c58d037477aa38))
* **desktop-native:** ✨ close the open parity gaps with the web ([21d56cf](https://github.com/115jon/yap/commit/21d56cf799ac90cacf42fc785a3a21059ae9b12a))
* **desktop-native:** ✨ detect games and show what people play ([cbf48f1](https://github.com/115jon/yap/commit/cbf48f153397f61fb24cfe94983873176b33e2ec))
* **desktop-native:** ✨ join voice through single admission ([9521418](https://github.com/115jon/yap/commit/9521418e5682ccd66c9fcaf0898a09d07a7536f6))
* **desktop-native:** ✨ let people turn others up to 400% ([b8d05d3](https://github.com/115jon/yap/commit/b8d05d378d2b257df78a51685f546160efc38614))
* **desktop-native:** ✨ lock yap name styles to the plan's perk ([bce2955](https://github.com/115jon/yap/commit/bce295505c1ce506c19e6a99a62c8b57892112b4))
* **desktop-native:** ✨ match call screens, sign-in and floating cards ([3046e75](https://github.com/115jon/yap/commit/3046e75bc94c04fd2f7c9961d5abdb27fe734fd1))
* **desktop-native:** ✨ match settings screens and add chat details ([fb7ef8c](https://github.com/115jon/yap/commit/fb7ef8c51edd56c3ae6fce7ef5dc7b39ddb3d396))
* **desktop-native:** ✨ match the web's motion and transitions ([4088a21](https://github.com/115jon/yap/commit/4088a21ca06195ffaf492f3d75a43375258b681d))
* **desktop-native:** ✨ match web pickers, media viewer and server menu ([a288a9e](https://github.com/115jon/yap/commit/a288a9ed9b1a2d6a1d23fd52a3f4555ef4c1a51e))
* **desktop-native:** ✨ offer deadlock live stats in registered games ([6966fcb](https://github.com/115jon/yap/commit/6966fcb6fba50bcd4ac9c5a805421ed867171d02))
* **desktop-native:** ✨ open the full profile from the popout and menu ([88276c2](https://github.com/115jon/yap/commit/88276c2fca25b3f1d6fc143cf55d130d3c9555a5))
* **desktop-native:** ✨ own deep links from the installed app only ([e870653](https://github.com/115jon/yap/commit/e870653f3a1fbf0b616cd2e4a87e9f1244f004bc))
* **desktop-native:** ✨ paint the yap name styles and wave ([6f20f8e](https://github.com/115jon/yap/commit/6f20f8e254b7634414b9c23b6bbf82132fee19ab))
* **desktop-native:** ✨ pick colours in-app, with an eyedropper ([3c0d392](https://github.com/115jon/yap/commit/3c0d3923515267ebd0109d898cf5e3b3a807b256))
* **desktop-native:** ✨ play all audio through one echo-cancelled output ([f2b0c3f](https://github.com/115jon/yap/commit/f2b0c3f7eff802ca2c88199d7104488d26d98b36))
* **desktop-native:** ✨ play link embeds and add collectibles and shop ([d115232](https://github.com/115jon/yap/commit/d115232d9806a9ee5cdb6f235da9680a92d3fd0e))
* **desktop-native:** ✨ play webm and video attachments in place ([bda9213](https://github.com/115jon/yap/commit/bda9213beefd09678bb749b563de0a4c42cc08ab))
* **desktop-native:** ✨ read deadlock live state from its console log ([dd660ec](https://github.com/115jon/yap/commit/dd660ecd5d5c3924b74e35242c3be4ec1115a9c7))
* **desktop-native:** ✨ read updates from the native github releases ([7197cd3](https://github.com/115jon/yap/commit/7197cd393da0dba34d1daf2e6fe6eb053b24f54a))
* **desktop-native:** ✨ rename to yap and take over from the tauri app ([1fa649c](https://github.com/115jon/yap/commit/1fa649cd8b70a858bb4bd8a9ffbf000af2759e1c))
* **desktop-native:** ✨ say what fits when an upload is too big ([567931c](https://github.com/115jon/yap/commit/567931ce768cd6df58c788cef7e54405dfee1b4c))
* **desktop-native:** ✨ send deadlock live state with game activity ([a78064a](https://github.com/115jon/yap/commit/a78064abbdcca0db917ac266fbfb2ebcc86b5ff9))
* **desktop-native:** ✨ show and edit profile boards ([b456630](https://github.com/115jon/yap/commit/b4566305a297415aa1d2c5c59d2a760724627055))
* **desktop-native:** ✨ show stage resolution and frame rate ([4b9612c](https://github.com/115jon/yap/commit/4b9612c28e073e349a49664adc5885d46e825d84))
* **desktop-native:** ✨ show the full avatar on stage in its own light ([f35dcf1](https://github.com/115jon/yap/commit/f35dcf13200414ae6c826fd18aa9d9b6e74fb651))
* **desktop-native:** ✨ survive GPU loss and missing Media Foundation ([dc2cb9b](https://github.com/115jon/yap/commit/dc2cb9baab4316c6d6f2091ac387df650bcb4774))
* **desktop-native:** ✨ tone-map shares from HDR displays ([4da3245](https://github.com/115jon/yap/commit/4da324524a1b11c4d862b748e494479b62f69d71))
* **desktop-native:** accept v4 releases and ship the obs hook's sources ([d928a98](https://github.com/115jon/yap/commit/d928a98541c5e85df88b83b5195f84b57d1f4cc2))
* **desktop-native:** bring the native client and its signed release workflow onto main ([58a769e](https://github.com/115jon/yap/commit/58a769e28c8e932c70bf70f64b002cb67bda5258))
* **desktop-native:** send live Deadlock state from the game log ([6795a3c](https://github.com/115jon/yap/commit/6795a3ca03b9cd2373557ed28b9e472d662975f2))
* **desktop-native:** show and edit profile boards ([6584935](https://github.com/115jon/yap/commit/65849355089f45b95e197313af5c0a3fcb4329ee))
* **desktop:** ✨ hand tauri installs over to the native app ([5053847](https://github.com/115jon/yap/commit/505384733c05a3ae0451aac918e0f3eb33dd9bc0))
* **desktop:** hand tauri installs over to the native app ([6ea3228](https://github.com/115jon/yap/commit/6ea32284634f951b03f3c0fb39342467b68c0a79))
* **presence:** ✨ show the game a user is playing ([e246d4b](https://github.com/115jon/yap/commit/e246d4b3384d1b3e0cd102ad55b9588a8bb7003e))
* **presence:** show the game a user is playing ([f854a7e](https://github.com/115jon/yap/commit/f854a7e285b16a954861b074f0b980e49d6a1133))
* **profile-board:** ✨ add the deadlock widget ([a2df0da](https://github.com/115jon/yap/commit/a2df0da2abd224cefe9cf30468d1681400be5cbf))
* **profile:** ✨ add profile board storage and api ([73e8be3](https://github.com/115jon/yap/commit/73e8be30567ba2741669817ef64be62cdf2c8f1b))
* **profile:** ✨ add the activity and wishlist tabs ([d48c880](https://github.com/115jon/yap/commit/d48c880026e413e785c8406a8d8739d70f574295))
* **profile:** ✨ edit boards in place and in the studio ([af24d28](https://github.com/115jon/yap/commit/af24d28448f31e1a95e38fba6a0087a1613efc9d))
* **profile:** ✨ open the full profile from the popover avatar ([94d0ac3](https://github.com/115jon/yap/commit/94d0ac33217c3daa38e516ae74140439e1e63ede))
* **profile:** ✨ render profile boards on the rack ([d9af343](https://github.com/115jon/yap/commit/d9af34398ff52e8e91a75461404b3b0c4a7480eb))
* **profile:** ✨ show connections on profiles ([b7ac21e](https://github.com/115jon/yap/commit/b7ac21e460d1d2ab689bac824779e2c4b6ba7753))
* **profile:** ✨ show the board beside the full profile ([a6b02b1](https://github.com/115jon/yap/commit/a6b02b11dc92c479e92a9f671e6728c2a6fa7089))
* **profile:** ✨ write activity events where tracking already happens ([426b6ea](https://github.com/115jon/yap/commit/426b6eab0b2331c939e4b72f823967e68d3a7f9c))
* **profile:** ✨ yap display name styles, ten effects and wave ([2a24024](https://github.com/115jon/yap/commit/2a24024e0c09c27cc3ceec40e644c0cf886a6138))
* **profile:** add profile widget boards, activity and wishlist ([08c5ebc](https://github.com/115jon/yap/commit/08c5ebc1977dd6ca8afbd60c0862780f870cbc4e))
* **profile:** add the Deadlock stats widget ([c0346be](https://github.com/115jon/yap/commit/c0346bedc0ed4c0c9fb1883c2a6ecf9bdd0a6181))
* **profile:** open the full profile from the popover avatar and menu ([5d8d77a](https://github.com/115jon/yap/commit/5d8d77a963512438157ad71fda7ba9b6ab47efbb))
* **profile:** yap display name styles, ten effects and wave ([e78451f](https://github.com/115jon/yap/commit/e78451f87a0b1b5ccbddb5678baecc930809b631))
* **protocol:** ✨ add a structured deadlock live state to game activity ([e76ad7e](https://github.com/115jon/yap/commit/e76ad7e063a1a806c7dab7cd5245e2ab2260af90))
* **realtime:** ✨ check deadlock live state and move the stats cadence ([add42d5](https://github.com/115jon/yap/commit/add42d5e8ca8c3d59d1591d20b34695beca08dd7))
* **realtime:** ✨ time out each connect step, wake on network change ([8abe51c](https://github.com/115jon/yap/commit/8abe51c16c8aac959bec297bfdea25a9de344571))
* **servers:** ✨ let members leave a server ([c0d0030](https://github.com/115jon/yap/commit/c0d0030ce7ee545ec1030bb3c3ee2cde14594257))
* **servers:** members can leave a server ([12610e9](https://github.com/115jon/yap/commit/12610e9a6009d128f4472e4924e90fe246590a81))
* **settings:** ✨ add the connections page ([58604a1](https://github.com/115jon/yap/commit/58604a1197edbe4059e8d700cd63c7b5e5e6f789))
* **tiers:** ✨ founder grant, badges, account stats and perk limits ([a3bbe87](https://github.com/115jon/yap/commit/a3bbe8787145a5b169b9e43312b4143fba8192ed))
* **tiers:** founder grant, badges, account stats and perk limits ([6dec681](https://github.com/115jon/yap/commit/6dec681d6c8b7e8b245d5504cafcd00a1754a2ea))
* **ui:** ✨ let a side panel leave the back button to a router ([79a2397](https://github.com/115jon/yap/commit/79a2397da94571158dad6bce51f40464e589696d))
* **uploads:** ✨ large attachments go up in resumable parts ([00c67f6](https://github.com/115jon/yap/commit/00c67f625add48379448c74f58b4caab13ee3ac3))
* **uploads:** ✨ say what fits instead of the file is too large ([409aa55](https://github.com/115jon/yap/commit/409aa55e721dd50d46acafee4718635816ccf6e4))
* **uploads:** large attachments go up in resumable parts ([1502b7b](https://github.com/115jon/yap/commit/1502b7b44ec6fe0432f21368272fd34b26ed8ec3))
* **uploads:** say what fits instead of the file is too large ([4712375](https://github.com/115jon/yap/commit/47123751cd223bb580b10e52983ec83bd32265be))
* **voice:** ✨ light the focused stage person card with their picture ([95ccdf8](https://github.com/115jon/yap/commit/95ccdf84e81af4f4d847b2c2735b522d15b6589d))
* **voice:** ✨ recover stalled remote cameras or mark them unavailable ([8b90b79](https://github.com/115jon/yap/commit/8b90b7975e43eadc81be86430548e87496ab6aa3))
* **voice:** ✨ turn people up to 400% with their own limiter ([ce0b093](https://github.com/115jon/yap/commit/ce0b093b90919ba7443587caba83dc1f96bd3334))
* **voice:** show a focused person on the stage with ambient colour ([11f0e0e](https://github.com/115jon/yap/commit/11f0e0eede83016746c8a610d5be199b53360e16))
* **voice:** turn people up to 400% with their own limiter ([e81cd18](https://github.com/115jon/yap/commit/e81cd18cf1c0c1e27e0d83c8a55f3b8d8b63bb5c))


### Bug Fixes

* **admin:** 🐛 keep a kova outage from locking an admin out ([9f09d0e](https://github.com/115jon/yap/commit/9f09d0e431bdced308fdb795189f6bf70d075cca))
* **admin:** 🐛 never repeat a lost write and ride out a gate blip ([206f968](https://github.com/115jon/yap/commit/206f968c57bbc52ed6f416b992ed8e8156f54086))
* **auth:** 🐛 remove the legacy account claim ([9067dda](https://github.com/115jon/yap/commit/9067ddad936038dbfe062aa4ae88f04b259fe5b4))
* **auth:** remove the legacy account claim ([773bdf7](https://github.com/115jon/yap/commit/773bdf7e41c3eeeeaeb6f542f780d1127872d674))
* **calls:** 🐛 ignore a ring stop that belongs to another call ([c77e87a](https://github.com/115jon/yap/commit/c77e87a660d566bbdb4bd806341ebeb666888d03))
* **calls:** a second caller no longer ends an active DM call ([9da8d1d](https://github.com/115jon/yap/commit/9da8d1d1ffe30901b44e29898f587c96c06e26ed))
* **chat:** 🐛 drop the Open links in Yap Native setting ([638e7e2](https://github.com/115jon/yap/commit/638e7e296fd525a141698ddea9ec1c2f58c2be89))
* **chat:** 🐛 send invite expiry and use limits the server reads ([fde6306](https://github.com/115jon/yap/commit/fde6306bd0b152d3b05bb05c35e77be43b58c626))
* **chat:** 🐛 show voice status text in the audit log ([0fa9b45](https://github.com/115jon/yap/commit/0fa9b457704158ef670d61ca7762fb979b376bcc))
* **chat:** drop the Open links in Yap Native setting ([817d2c6](https://github.com/115jon/yap/commit/817d2c6a2b5401dba2d7a5630cc801c4f09cfc64))
* **chat:** invite expiry and use limits now apply from the invite dialog ([f484ed7](https://github.com/115jon/yap/commit/f484ed71413ce9f11851d579c527c759ec1fa0c3))
* **chat:** show voice status text in the audit log ([969f67d](https://github.com/115jon/yap/commit/969f67d26e398e8851679e7438f4eb24b6b5e681))
* **deadlock:** 🐛 keep the fetcher's last good copy through api trouble ([5022548](https://github.com/115jon/yap/commit/5022548e476adc68202dbdf51f27f23481a7db4d))
* **deadlock:** 🐛 never let a null account id stall tracking cleanup ([a564736](https://github.com/115jon/yap/commit/a564736818e1c91aeccb40712aa30329bb089c25))
* **desktop-native:** 🐛 add the dry run line to the release body as text ([d69412b](https://github.com/115jon/yap/commit/d69412b88876bf3d5c1aeb7f54735fdd84da1a26))
* **desktop-native:** 🐛 build native releases on the vs 2022 image ([d1e2cbe](https://github.com/115jon/yap/commit/d1e2cbec9a65268d197b0f2bafc017f9cd5f7257))
* **desktop-native:** 🐛 delimit the feed name in the previous release log ([9387ebb](https://github.com/115jon/yap/commit/9387ebbe1b5dc52feb8ae0c5a9f54e67bc94f45b))
* **desktop-native:** 🐛 dim the whole window under side sheets ([0ad0a7d](https://github.com/115jon/yap/commit/0ad0a7dd2d27df9ea9b90f0a921cc61ac39d0773))
* **desktop-native:** 🐛 fix scrolling, gif loops, text and media tiles ([db5834f](https://github.com/115jon/yap/commit/db5834f76d6d56c895820a2508fc8436d3e409d7))
* **desktop-native:** 🐛 give paid plans 25 mb avatars and banners ([1c2a990](https://github.com/115jon/yap/commit/1c2a990b13b304fedb4759e483af34dc4db7e505))
* **desktop-native:** 🐛 harden dm calls and media rebuilds ([54ec0c5](https://github.com/115jon/yap/commit/54ec0c506acf3e8a7b73555dedd99d72ca003238))
* **desktop-native:** 🐛 harden settings, threads and deep links ([99c79dc](https://github.com/115jon/yap/commit/99c79dc96126e9d966b674e1713ba5f1e2be0a44))
* **desktop-native:** 🐛 harden the profile board after review ([afd6292](https://github.com/115jon/yap/commit/afd62922b9742700d32fb9f0bb51153891e1f7ea))
* **desktop-native:** 🐛 keep empty message rows as tall as the avatar ([e4b9262](https://github.com/115jon/yap/commit/e4b92620dfb22c433c79ae9e75c78b42c859db18))
* **desktop-native:** 🐛 keep pulled tracks flowing on our own offers ([779846b](https://github.com/115jon/yap/commit/779846ba01d0639b2c3efd01eaf206c7cf922aa4))
* **desktop-native:** 🐛 keep the mic working across calls and standby ([26d05f2](https://github.com/115jon/yap/commit/26d05f20bc7203792918338459870109f54203a0))
* **desktop-native:** 🐛 keep the profile title comment ascii ([257006b](https://github.com/115jon/yap/commit/257006b526b439abc9ef32629a84900273ab0210))
* **desktop-native:** 🐛 keep the profile title comment ascii ([a8204c1](https://github.com/115jon/yap/commit/a8204c170af572a29db9edfe14f3f53e084e0146))
* **desktop-native:** 🐛 keep video volume reachable, scrub smoothly ([f3ad042](https://github.com/115jon/yap/commit/f3ad042ecf912b8067af7d6ca4001b9e8b054585))
* **desktop-native:** 🐛 let error toasts go by themselves ([348a428](https://github.com/115jon/yap/commit/348a4289890d9cba2c10f918c3eab37c32d4f64b))
* **desktop-native:** 🐛 match pickers, cursors, modals; clear ghosts ([9ebe79e](https://github.com/115jon/yap/commit/9ebe79ebc24ec792574be3865458e730ab711823))
* **desktop-native:** 🐛 page releases until the channel has one ([ec9b72c](https://github.com/115jon/yap/commit/ec9b72cb5741f1db91553946a1d20c7ce6231519))
* **desktop-native:** 🐛 read shared call authors after the merge ([d3ff2e9](https://github.com/115jon/yap/commit/d3ff2e92ade52ba13a2314f13b515a2937d6d1d8))
* **desktop-native:** 🐛 reconfigure the build when the qt dir changes ([10425e0](https://github.com/115jon/yap/commit/10425e07893af052d4d33148cd6dd9d5a1e6e2bc))
* **desktop-native:** 🐛 recover hardware shares and stop background loops ([925bdf6](https://github.com/115jon/yap/commit/925bdf64e0ef4664124caf53de26decc2cd1bc4d))
* **desktop-native:** 🐛 recover stuck videos with a retry ([11292b6](https://github.com/115jon/yap/commit/11292b6d72f71cf59b9c5eb21541a262b7421c1b))
* **desktop-native:** 🐛 render changed vibe media and fix vibe uploads ([982313e](https://github.com/115jon/yap/commit/982313e2c6daa16c0dd15208b1920cd730ea1f94))
* **desktop-native:** 🐛 render text like chromium's directwrite ([2e5ba67](https://github.com/115jon/yap/commit/2e5ba6794c20dc5fc9323ed3a52ad593934c7494))
* **desktop-native:** 🐛 say playing in full, drop the stand-in game icon ([9cabefd](https://github.com/115jon/yap/commit/9cabefd9b5f920766fa41d68f37d3c5b9f23dabb))
* **desktop-native:** 🐛 scale cleanly across monitors and join on click ([cdeaf24](https://github.com/115jon/yap/commit/cdeaf246284f4d9ceefd42bf9d8792b7afca6bfd))
* **desktop-native:** 🐛 show and play the picture in the avatar crop ([c7a93bf](https://github.com/115jon/yap/commit/c7a93bf51156e213b3d0b9b32a8c8f37d72cbef2))
* **desktop-native:** 🐛 show only the game name in the account row ([b4a64f2](https://github.com/115jon/yap/commit/b4a64f28cc28253f45ba6775cb53c46ca8b490a3))
* **desktop-native:** 🐛 stop ducking by opening the console default ([0b3885d](https://github.com/115jon/yap/commit/0b3885d573a67322839e775996c0d5d7cfc2061b))
* **desktop-native:** 🐛 stop list transitions stranding rows and tiles ([b8f5fd8](https://github.com/115jon/yap/commit/b8f5fd8f905089badbf5caa1ae758c094080aa56))
* **desktop-native:** 🐛 stop popup click-through and match hover states ([18d4a43](https://github.com/115jon/yap/commit/18d4a43e7bbfb1f7bea31aa41e27f3175154880b))
* **desktop-native:** 🐛 stop the crash on the minimize button ([53a7b63](https://github.com/115jon/yap/commit/53a7b635d57e4178f82229560307c1d97970398e))
* **desktop-native:** 🐛 stop turning other apps down during calls ([0528b31](https://github.com/115jon/yap/commit/0528b31a7c289007b47881bafefd0aecbe294db5))
* **desktop-native:** 🐛 uninstall tauri only after the app has started ([1ede0ad](https://github.com/115jon/yap/commit/1ede0ad09a8b522634b5b74098ff74737e7fa925))
* **desktop-native:** 🐛 wrap the voice privacy tab in its popup ([7dac027](https://github.com/115jon/yap/commit/7dac027ab23a713f3bfa264b42a150d02518c8bd))
* **desktop-native:** 🐛 write the toolchain stamp where it belongs ([ebf3331](https://github.com/115jon/yap/commit/ebf3331a75c3f8732aa696169a3d957d79d74e34))
* **desktop:** 🐛 call the native app yap in web copy ([a258dda](https://github.com/115jon/yap/commit/a258dda5defac1a1203e03b793291dcd7ede011c))
* **desktop:** call the native app Yap in web copy ([501ec3c](https://github.com/115jon/yap/commit/501ec3c848e12a2c6500a8746e8bd5055a749cef))
* **embeds:** 🐛 resolve instagram again, send embeds with the message ([6479f06](https://github.com/115jon/yap/commit/6479f06541b0fe6077fd448f7d45b7f787b0f6ab))
* **embeds:** instagram embeds resolve again, and link embeds arrive with the message ([00242f6](https://github.com/115jon/yap/commit/00242f66879ee5129f127cab175c0c9c7c167dd1))
* **home:** 🐛 serve the latest release's installer on the download button ([b11d0f6](https://github.com/115jon/yap/commit/b11d0f6bd080359dd5b25d7cfc2209d38db73ffe))
* **home:** serve the latest release's installer on the download button ([597f530](https://github.com/115jon/yap/commit/597f5302e67536ea82c304d5a9dc6719aa9f4045))
* **listen-together:** 🐛 drop a refused visitor id and back off failures ([c47ddf8](https://github.com/115jon/yap/commit/c47ddf8d12f4677eb3010deca6b85b2636b30ec5))
* **listen-together:** 🐛 keep search and resolve cache writes alive ([a4028c3](https://github.com/115jon/yap/commit/a4028c3f72469d9dbbae4f12976f9997f733fc64))
* **mobile:** 🐛 dim voice members that are reconnecting ([0f2c25c](https://github.com/115jon/yap/commit/0f2c25c86fb4fe0c9b9e587bd4732bfbd83aafca))
* **mobile:** 🐛 keep webrtc from crashing on a closed peer connection ([3b770d1](https://github.com/115jon/yap/commit/3b770d1387d39dbd6ee17907e91fdc5f362ee41e))
* **mobile:** 🐛 load the profile when the network comes back ([8720ed5](https://github.com/115jon/yap/commit/8720ed5913f6d3294793db8bbdeb05cb7281ff7e))
* **mobile:** 🐛 only cancel ticket requests when a ticket stalls ([58150a2](https://github.com/115jon/yap/commit/58150a2a5e85ee966289f2a6a6c908f161e09b0f))
* **mobile:** 🐛 reconnect every socket after the network drops ([84812f5](https://github.com/115jon/yap/commit/84812f55cdda35d3dbc9a669e4ae0b7e6ec284c8))
* **mobile:** 🐛 show a re-pulled camera as loading from its first add ([33823e6](https://github.com/115jon/yap/commit/33823e6687e61fddfc31165a5ebdda0d9beb24d3))
* **mobile:** reconnect every socket after the network drops ([3be4b64](https://github.com/115jon/yap/commit/3be4b641718a4706aa1a8a898ac28d3d9ce6866a))
* **presence:** 🐛 fetch game icons with a redirect mode Workers support ([e8dd86b](https://github.com/115jon/yap/commit/e8dd86b8eb4c41e630fdca1f02180ba435793267))
* **presence:** 🐛 say playing in the user panel, drop the stand-in icon ([5d94ab6](https://github.com/115jon/yap/commit/5d94ab68520ae2b8e249820848742b29fbf633f2))
* **presence:** fetch game icons with a redirect mode Workers support ([75bd92a](https://github.com/115jon/yap/commit/75bd92a3894d41a41198ce0387ef613ec71dbd81))
* **presence:** say playing in the user panel, drop the stand-in icon ([becae1d](https://github.com/115jon/yap/commit/becae1d5c32ab558a6dffb8e60a79b0c37f5eed2))
* **profile-board:** 🐛 explain guestbook denials and refetch after save ([c50ed0f](https://github.com/115jon/yap/commit/c50ed0f2fe969ba29159ef2628f0ed05b4e198e0))
* **profile-board:** 🐛 fit the deadlock plate to its mockups at any width ([e275321](https://github.com/115jon/yap/commit/e2753213a6039622d8191c83e375a333e4d9eda5))
* **profile:** 🐛 clear the save bar once a normalized draft is saved ([e36e2c7](https://github.com/115jon/yap/commit/e36e2c74ad2e4ae1f715c723878985b693ffa9d3))
* **profile:** 🐛 number the profile board migration 043 ([d57c0b3](https://github.com/115jon/yap/commit/d57c0b392ddeee7c4c674ca66cbf9fd4ccec9d22))
* **profile:** 🐛 put the board beside the card and fix empty states ([a6d90fe](https://github.com/115jon/yap/commit/a6d90fe60c028f08935613f465507719fc6ac67f))
* **profile:** clear Save changes once a save lands ([904676b](https://github.com/115jon/yap/commit/904676b981949deb6bfffcecd0dc89e8551036e9))
* **profile:** put the board beside the card and explain guestbook denials ([8cfecfa](https://github.com/115jon/yap/commit/8cfecfab92ae4515875b34388a5eb22d9c9906b7))
* **realtime:** 🐛 harden deadlock live state against spoofing and floods ([566a1a6](https://github.com/115jon/yap/commit/566a1a662c22e4e8eee5aba06fb35334e72ee4a1))
* **realtime:** 🐛 hold a voice participant's tracks across a reconnect ([dc433cb](https://github.com/115jon/yap/commit/dc433cbf1e15a84a14c234bb72c674d47afc7da1))
* **realtime:** 🐛 let a resume take over a session still live elsewhere ([a712c5d](https://github.com/115jon/yap/commit/a712c5d74926a5c5a4936f7983385ff6c70e9728))
* **realtime:** 🐛 skip a live-session takeover from a closing socket ([a1a7d28](https://github.com/115jon/yap/commit/a1a7d28fe26b57444f85462cfae683b3273f7b95))
* **rooms:** 🐛 return to the room after signing in ([a9694ba](https://github.com/115jon/yap/commit/a9694ba5e21e2ebe378bcc5892e96502219572e9))
* **rooms:** return to the room after signing in ([a2b8f7f](https://github.com/115jon/yap/commit/a2b8f7f02985e0550657b5f851f86955a9561498))
* **shop:** 🐛 move the catalog refresh to admin and report its failures ([7048826](https://github.com/115jon/yap/commit/70488269b841a0e7a9bed29cd2837fef1d43fa40))
* **shop:** surface catalog refresh failures and move refresh to admin ([7518871](https://github.com/115jon/yap/commit/7518871f203bb21b6abf11d6f4c7b4bdad5b8f0e))
* **ui:** 🐛 let popovers and menus scroll over a modal dialog ([b27b761](https://github.com/115jon/yap/commit/b27b7611d4f2c8d431d0030a31deb8aa99a5d0a3))
* **ui:** 🐛 skip the back-entry cleanup once the window is gone ([53d982c](https://github.com/115jon/yap/commit/53d982c1b01b3f5f2a85febbe81799e44de3d1c9))
* **ui:** 🐛 stop panels popping a route pushed over their back entry ([4cc934c](https://github.com/115jon/yap/commit/4cc934c4a8e6d4e0f28e31ad6624931ff4b2b618))
* **ui:** 🐛 tell a panel's own history entry by its id, not length ([b455511](https://github.com/115jon/yap/commit/b455511b4d70f46d479ececbe0deea27524f997f))
* **ui:** let popovers and menus scroll over a modal dialog ([30d2a58](https://github.com/115jon/yap/commit/30d2a5860bce87c9f0de72c2957f385ab9017505))
* **uploads:** 🐛 give paid plans 25 mb avatars and banners ([841f527](https://github.com/115jon/yap/commit/841f5270876d1bf393d8dc20a2db05523b030a3a))
* **uploads:** give paid plans 25 MB avatars and banners ([5772833](https://github.com/115jon/yap/commit/5772833354a1b9f5bd50986439eeed43f8b198f5))
* **voice-media:** 🐛 give a re-pulled camera longer for its first frame ([924c720](https://github.com/115jon/yap/commit/924c720fc2d90899518c2df2cf8f2c0e90abaab0))
* **voice-media:** 🐛 pull a closed camera alias fresh from every path ([a4ec763](https://github.com/115jon/yap/commit/a4ec76306fd8a671428c0976fa3c8e885b95a633))
* **voice-media:** 🐛 show a re-pulled camera as loading until measured ([7a08a5a](https://github.com/115jon/yap/commit/7a08a5a688ff44fc8745b1e17bf364d55c2a626c))
* **voice:** 🐛 abort a call socket's ticket request with its attempt ([8298030](https://github.com/115jon/yap/commit/8298030f6a01f4f431237b11d3190d3f98af7c8d))
* **voice:** 🐛 count a silent session's grace from its last heartbeat ([f77070d](https://github.com/115jon/yap/commit/f77070d23bba27f34703e9046596a1026299fb1a))
* **voice:** 🐛 hide the resolution readout of a camera not showing ([ea80033](https://github.com/115jon/yap/commit/ea80033b7ca6323b9831b8d2e35c8de496d0494d))
* **voice:** 🐛 read camera frames from the receiver until stats match ([66e2d91](https://github.com/115jon/yap/commit/66e2d91b4ed88b2a55ad43bb538cb4185379c5cd))
* **voice:** a camera turned back on or stalled no longer stays black for viewers ([c38fadc](https://github.com/115jon/yap/commit/c38fadc3c3bb21136fd187eba14945175e9b92f8))
* **voice:** a dead client's seat no longer lingers for 3.5 minutes ([380ddfa](https://github.com/115jon/yap/commit/380ddface604cc8fa56deedb4ccda69681d74a2d))
* **voice:** a voice socket reconnect no longer cuts the speaker's audio ([096e357](https://github.com/115jon/yap/commit/096e357c919ca14f353b99c9c8d73e03af891f02))


### Performance Improvements

* **desktop-native:** ⚡️ decode streamed GIFs off the GUI thread ([38b23b8](https://github.com/115jon/yap/commit/38b23b85e496267f02d25c3477043eff77892ba5))
* **desktop-native:** ⚡️ decode vp9 on the gpu and reuse gif textures ([d2803ae](https://github.com/115jon/yap/commit/d2803aedb4291a008beab98d7063e26531dbadba))
* **desktop-native:** ⚡️ idle near zero and pause hidden animations ([25fbec7](https://github.com/115jon/yap/commit/25fbec7bd111b14031b408cdf472100f5234de60))
* **desktop-native:** ⚡️ load popups lazily and fix stale voice rosters ([a9a54bd](https://github.com/115jon/yap/commit/a9a54bd16e25ca3dbaf1632f146ee36830451ac8))
* **desktop-native:** ⚡️ move to qt 6.11 and decode h264 on the gpu ([ea4503f](https://github.com/115jon/yap/commit/ea4503fa1693d63817794bfebc569868b2304c2e))
* **desktop-native:** ⚡️ resize without lag, freezes or trailing strips ([710d973](https://github.com/115jon/yap/commit/710d973d416a3e5aecb46b78254bd062e5ca35ff))
* **desktop-native:** ⚡️ resolve pasted links before the message is sent ([ee59622](https://github.com/115jon/yap/commit/ee596221259019fb2ddde48ba993f9476f0ae474))
* **desktop-native:** ⚡️ rest picker clips on stills with one player ([e285a3c](https://github.com/115jon/yap/commit/e285a3cde70061ce6b4e7c67e3cae24b81304be2))
* **desktop-native:** ⚡️ run qmlcachegen once per module on every core ([068b921](https://github.com/115jon/yap/commit/068b9216f265eb3fe6d348b88b5663e52eab026d))
* **desktop-native:** ⚡️ shrink the exe and fix the settings leak ([59acb1e](https://github.com/115jon/yap/commit/59acb1e5982cec6960697e6bffd69745520b9f3b))
* **desktop-native:** ⚡️ stop toast and camera blur memory growth ([6974ae9](https://github.com/115jon/yap/commit/6974ae94165b884d5c282fad818cc0b1ce713812))
* **desktop-native:** ⚡️ switch channels instantly from a warm cache ([6282d12](https://github.com/115jon/yap/commit/6282d123c9a09cb033190e60e223a4299a84c414))
* **desktop-native:** ⚡️ zero-copy video decode and share message authors ([f73a2db](https://github.com/115jon/yap/commit/f73a2dba13a544e77922ec112a86f80cbc67a513))
* **listen-together:** ⚡️ resolve audio via visionos and skip home page ([3d34f0a](https://github.com/115jon/yap/commit/3d34f0a7bd3f620744be05e8bf13430e9a878da6))
* **listen-together:** ⚡️ warm the next queued track while one plays ([c1bde66](https://github.com/115jon/yap/commit/c1bde666b77aeda16ed303f6350873a5221c0909))
* **listen-together:** ⚡️ warm the next track without fetching media ([bdf4ed6](https://github.com/115jon/yap/commit/bdf4ed6e9cab089fe27483570d95501688bcbcd8))
* **listen-together:** tracks, seeks and searches start sooner ([9018b16](https://github.com/115jon/yap/commit/9018b166fa5037ad2d175b667e40bc0c95044258))

## [3.13.0](https://github.com/115jon/yap/compare/v3.12.0...v3.13.0) (2026-11-05)


### Features

* **mobile:** ✨ join voice with a single admission ([c5f3357](https://github.com/115jon/yap/commit/c5f3357fd6dcec4dd0b6c1630b0a59f9828d0d9b))
* **mobile:** ✨ pull simulcast cameras at their top layer ([0e74233](https://github.com/115jon/yap/commit/0e74233deef43e3782128d0cdf17fcf5d427e64d))
* **realtime:** ✨ admit a voice join with one request ([0652e6e](https://github.com/115jon/yap/commit/0652e6e3a877fd3eec4f030594999f0a04d3d774))
* **realtime:** ✨ share one socket core and gate opcodes by socket role ([2d026c9](https://github.com/115jon/yap/commit/2d026c970e8b98faa93aeba51f530a0f89387bd5))
* **realtime:** one socket core for both rooms, with opcodes gated by socket role ([ab548bc](https://github.com/115jon/yap/commit/ab548bc8617e932da1550018a04819a5deea9b50))
* **voice-media:** ✨ close kept opt-in pulls on request ([a070cef](https://github.com/115jon/yap/commit/a070cef205c29f8d2a39d330f815299b4fbece04))
* **voice-room:** ✨ relay simulcast layers and request rid fallback ([8bcfe8c](https://github.com/115jon/yap/commit/8bcfe8cfa802df9a021396ee757645c99ee62fca))
* **voice:** ✨ add a publication reconciler to the voice package ([7322167](https://github.com/115jon/yap/commit/732216730c1a6cf6d8c62529deddb666c7f0c216))
* **voice:** ✨ add a voice session state machine package ([60d2fc2](https://github.com/115jon/yap/commit/60d2fc22a2b0a0de4142335b4f8e4ec22e839352))
* **voice:** ✨ add the device rules to the voice package ([fba1ea6](https://github.com/115jon/yap/commit/fba1ea6219cd5591105268d89712f720cdde1af3))
* **voice:** ✨ add the screen share lifecycle to the voice package ([16a8704](https://github.com/115jon/yap/commit/16a87048c715d1bed61d1b01c149768d77547e02))
* **voice:** ✨ give the publication reconciler a screen slot ([ab91930](https://github.com/115jon/yap/commit/ab9193093366e73e8ad8bfe46191a6f22ba8804d))
* **voice:** ✨ join voice with a single admission on web ([272f06e](https://github.com/115jon/yap/commit/272f06ed7cac42f0c36004596be689432af4ecf0))
* **voice:** ✨ keep a remote participant's media through their reconnect ([9600ec6](https://github.com/115jon/yap/commit/9600ec64d1bc1b522608115b9bb8d8d1e817e538))
* **voice:** ✨ make the room the one authority on voice channel rosters ([10c40a4](https://github.com/115jon/yap/commit/10c40a4129ca9cfe2acbadaf42c40c3f082ab7d3))
* **voice:** ✨ pull camera simulcast layers by rendered size ([4526b83](https://github.com/115jon/yap/commit/4526b839cea3534c2cedf2828a5d6c5c65a04529))
* **voice:** ✨ skip the send window when there is no leave trigger ([947048c](https://github.com/115jon/yap/commit/947048cbf2159d7b55f296b43698bd496e158ec3))
* **voice:** cameras send simulcast layers and viewers pull the one a tile needs ([015dca2](https://github.com/115jon/yap/commit/015dca2d0024e8bbf48413253ae266c79426afb0))
* **voice:** one admission request per voice join ([231c02c](https://github.com/115jon/yap/commit/231c02c868c0ebb53bcb78ef4eeb9b93f66c813e))
* **voice:** the room is the one authority on voice channel rosters ([32e24ce](https://github.com/115jon/yap/commit/32e24ce9eeaa154c4a922e15c833a3703f482ffd))


### Bug Fixes

* **calls:** 🐛 build the dm call room from the gateway user id ([346551c](https://github.com/115jon/yap/commit/346551c497bd445ebb00bf656ee8e9dd295aa2e6))
* **calls:** 🐛 prefer the gateway user id for the dm call room ([7d255cc](https://github.com/115jon/yap/commit/7d255ccb17b6574c61ed8cc7a332aec0981a2ca7))
* **chat:** 🐛 join the switch target after the old voice session left ([909b22e](https://github.com/115jon/yap/commit/909b22e1c24985234411106b1352dffb6acd353f))
* **chat:** switching voice channels joins the new channel again ([d5f93dc](https://github.com/115jon/yap/commit/d5f93dc1f2d2a7b8ea9c42860b05411f97f14718))
* **mobile:** 🐛 disconnect within the leave on a phone ([4b383f5](https://github.com/115jon/yap/commit/4b383f5ca3ff37ecc7a42b49c4942b509884e842))
* **mobile:** 🐛 stop pulling video in the background ([74be669](https://github.com/115jon/yap/commit/74be6696a6ca5bbb6ebc917290f01366595bbfe0))
* **mobile:** 🐛 watch video when joining from the channel list ([20c838c](https://github.com/115jon/yap/commit/20c838c3610faf1a20ffb457d872d6e5587d5661))
* **presence:** 🐛 show disconnected dm and friend rows as offline ([5a23dee](https://github.com/115jon/yap/commit/5a23deefedef1e828fb669845f7887c4a3cff786))
* **presence:** disconnected people no longer show online in DMs ([c8386a7](https://github.com/115jon/yap/commit/c8386a77f75f186b8e61f7e5555ddbd4b4527011))
* **realtime:** 🐛 keep the retired nonce table when its carry-over fails ([53223e7](https://github.com/115jon/yap/commit/53223e7701c2052b322c87b6bdc71502352c72d2))
* **realtime:** 🐛 retry voice identify when the join cannot be verified ([f539683](https://github.com/115jon/yap/commit/f5396838c16ac335c78b1be06f14b5665ad72aa8))
* **room:** 🐛 abandon an identify whose socket closed or was superseded ([b182633](https://github.com/115jon/yap/commit/b1826333545ca1251b6a211612fe196eb101e31a))
* **room:** 🐛 keep mute and deafen state on a re-sent voice channel join ([ebacb5f](https://github.com/115jon/yap/commit/ebacb5fe2ef13e40e4a26e36989ac015a6f8c04e))
* **voice-room:** 🐛 pull simulcast cameras at top layer for old clients ([ed71279](https://github.com/115jon/yap/commit/ed712798b157b53cb6e52bcc7bd1ce79a878a1df))
* **voice:** 🐛 drop a track publication whose publisher left mid-check ([a18b216](https://github.com/115jon/yap/commit/a18b21680009a6a4d4948debf3657c7d02b83c52))
* **voice:** 🐛 end lost sessions and release leftover state on leave ([d2b4312](https://github.com/115jon/yap/commit/d2b4312779504df254ad1d6671b6fc764b8cb1d1))
* **voice:** 🐛 end only the call a late voice leave belongs to ([1ea48e5](https://github.com/115jon/yap/commit/1ea48e5e5c8f6d550b010d1b23b2cbb6e4dba96d))
* **voice:** 🐛 end or fall back a native share that cannot reconnect ([d748069](https://github.com/115jon/yap/commit/d748069d043c6520bd4e1abd5eecda23ba21602a))
* **voice:** 🐛 keep a watched share's video pulled until the share ends ([48da625](https://github.com/115jon/yap/commit/48da625538df58fc90bae3733eb3c40b487de989))
* **voice:** 🐛 keep mute, device swaps and first capture through recovery ([93996a7](https://github.com/115jon/yap/commit/93996a710ad84a0873e3d81088257f40e32be4d1))
* **voice:** 🐛 keep saved audio devices across restarts ([8e5f38f](https://github.com/115jon/yap/commit/8e5f38f78356d3710230377cc5963fd66a4a2115))
* **voice:** 🐛 keep simulcast rids when the camera track is replaced ([5a2a637](https://github.com/115jon/yap/commit/5a2a6377d40d2b17db98c59b04a6427f4330fbcb))
* **voice:** 🐛 keep the fallback mic when a saved-device lookup fails ([12ee30c](https://github.com/115jon/yap/commit/12ee30c64c56e8d3d9008ddc6dfa71c9389c8489))
* **voice:** 🐛 keep unidentified voice sockets out of room broadcasts ([47bfd29](https://github.com/115jon/yap/commit/47bfd2936c6be152ab8b1a067860e8a1e4bb7856))
* **voice:** 🐛 keep voice rosters through room resets and seq drift ([3ac946d](https://github.com/115jon/yap/commit/3ac946d60b179db5041b89dbcf23a9c4fb280f3c))
* **voice:** 🐛 match saved devices by label before a shared groupId ([0c566e2](https://github.com/115jon/yap/commit/0c566e27f734f1eb918a789d1c3ba8d2319623de))
* **voice:** 🐛 only let a user disconnect their own voice session ([c76843d](https://github.com/115jon/yap/commit/c76843da65e44dd89b5cba416f5144e431566be2))
* **voice:** 🐛 reopen the saved mic and speaker once they are listed ([6e4e262](https://github.com/115jon/yap/commit/6e4e262e95c176deed447dd8b9547089aecdace9))
* **voice:** 🐛 reschedule the alarm after a failed voice identify ([b180bba](https://github.com/115jon/yap/commit/b180bbab4839851d64100adf31a0b9bbef71b682))
* **voice:** 🐛 serialize stream audio restarts and clear failed shares ([c9aa0e4](https://github.com/115jon/yap/commit/c9aa0e44f7a5ef0733e6e80588454860b2ab0e07))
* **voice:** 🐛 show a camera turned back on to viewers ([4ffd416](https://github.com/115jon/yap/commit/4ffd416908748a66e60005e41494522a468b22b7))
* **voice:** 🐛 show the still or loader until a tile has live video ([c7cf924](https://github.com/115jon/yap/commit/c7cf924cc4f866208a2592bb1c8058145967e474))
* **voice:** 🐛 stop replanning an unpublish the connection already made ([bd02e29](https://github.com/115jon/yap/commit/bd02e2986e71444dc164aa652c62f4e8b6edc5e4))
* **voice:** 🐛 stop stray screen captures and withdraw before native ([6da3041](https://github.com/115jon/yap/commit/6da30410e1f673bbaa060f5fc470a42242334dc4))
* **voice:** a camera turned back on reaches viewers, and layer switches land in 300 ms ([03eac9b](https://github.com/115jon/yap/commit/03eac9b401ed6ee52ecb3b193fdfbb151a927ec1))
* **voice:** close voice socket races and keep unidentified sockets out of the room ([793d059](https://github.com/115jon/yap/commit/793d059fcb336537d14a3633719592557807e0cb))
* **voice:** lost sessions end cleanly and native stream audio toggles ([81f1258](https://github.com/115jon/yap/commit/81f1258975ede81ce9b5ade88f8d800eaa3d4207))
* **voice:** only the session's own user can disconnect it from voice ([dd7900b](https://github.com/115jon/yap/commit/dd7900b6ce2c613fcd8761625c81c825b5d7e8c0))
* **voice:** saved microphone and speaker survive an app restart ([6180238](https://github.com/115jon/yap/commit/61802386aa5507bb924d39887288486578cb3929))


### Performance Improvements

* **voice:** ⚡️ pull screen video only once the viewer watches it ([fd276f1](https://github.com/115jon/yap/commit/fd276f1777a70c27937f5887750c2b1b767d80f5))
* **voice:** ⚡️ switch simulcast layers without waiting on the sfu ([2c71432](https://github.com/115jon/yap/commit/2c7143297a1e1b1af679232b2f90f500e943e3e3))

## [3.12.0](https://github.com/115jon/yap/compare/v3.11.0...v3.12.0) (2026-11-04)


### Features

* **permissions:** ✨ add the move members permission ([9964773](https://github.com/115jon/yap/commit/99647736e7e3298d100cb0bdb3962660617aea5c))
* **voice:** ✨ drag members between voice channels in the sidebar ([d66144b](https://github.com/115jon/yap/commit/d66144b3097c6f0e42ec3512991c792ba4147777))
* **voice:** ✨ move members between voice channels on the server ([7a4a840](https://github.com/115jon/yap/commit/7a4a8403dd1d37e10c8ba960a9d8b8751b24a2ef))
* **voice:** ✨ switch channels when a moderator moves you ([dfbc9fe](https://github.com/115jon/yap/commit/dfbc9fecb08b453c74fbcd2fdc7620d1c2c64148))
* **voice:** move members between voice channels ([2376e39](https://github.com/115jon/yap/commit/2376e397b3ea8f71ec51fe5eeada452ea43ab875))


### Bug Fixes

* **chat:** 🐛 join the move target only after the old session left ([5444e0d](https://github.com/115jon/yap/commit/5444e0dcbe289b58e20839ebc86c43db07268a9d))
* **listen-together:** 🐛 send youtube traffic through the egress vpn exit ([d0a6180](https://github.com/115jon/yap/commit/d0a61801056a5effca8e0988624744c2a9809c53))
* **listen-together:** send youtube traffic through the egress vpn exit ([24674dd](https://github.com/115jon/yap/commit/24674dd1ad6abb0fb5a2f6448d41de39bfe11eaf))
* **voice:** 🐛 tighten move grants and tell moves from takeovers ([5275c98](https://github.com/115jon/yap/commit/5275c98bf0e00974d910913bb77192736baf0ca9))

## [3.11.0](https://github.com/115jon/yap/compare/v3.10.1...v3.11.0) (2026-11-04)


### Features

* **auth:** ✨ sign in through kova at auth.115jon.com ([f93b375](https://github.com/115jon/yap/commit/f93b375478c892675f18485f6e4e99102b5a13eb))
* **auth:** ✨ sign in through kova at auth.115jon.com ([ae5fb30](https://github.com/115jon/yap/commit/ae5fb3063ef063043b4a7dd7abfa7cd1c5b22f93))


### Bug Fixes

* **capture:** 🐛 skip hooks that cannot load, as obs does ([e484c83](https://github.com/115jon/yap/commit/e484c831752d86d77185be25c59b31e5c1e18eed))
* **capture:** skip hooks that cannot load, as OBS does ([88a9171](https://github.com/115jon/yap/commit/88a9171a77dbb4a8f079dfad28af570ecb3f277b))
* **chat:** 🐛 fit the voice chat panel header ([b6f4baa](https://github.com/115jon/yap/commit/b6f4baa488f145a2dbd0db53c3b2733e6e01d2a6))
* **chat:** 🐛 keep gif picker clickable over dialogs ([8a749ba](https://github.com/115jon/yap/commit/8a749baced162d2bc1945112ad260d2aab762f09))
* **chat:** clickable GIF picker over dialogs, voice chat panel header ([5ffdedf](https://github.com/115jon/yap/commit/5ffdedf48713f9ea3004d0ac4bf41b2b21195afb))


### Performance Improvements

* **realtime:** ⚡️ cut round trips from voice join admission ([f1b02a6](https://github.com/115jon/yap/commit/f1b02a6e086bad8c5f102bce9d4daa538d408d3d))
* **voice:** ⚡️ prefetch join tickets and prewarm webrtc on intent ([8e7b83e](https://github.com/115jon/yap/commit/8e7b83ee7eb849c075958bd456eb042eed9fc625))
* **voice:** faster voice joins (fewer round trips, prefetch, prewarm) ([4287ef7](https://github.com/115jon/yap/commit/4287ef70bed756921a94703c73c05e1d08dddd44))

## [3.10.1](https://github.com/115jon/yap/compare/v3.10.0...v3.10.1) (2026-11-03)


### Bug Fixes

* **auth:** 🐛 wait for the sign-in code exchange and drop old hosts ([cb56ad9](https://github.com/115jon/yap/commit/cb56ad9a57e9dfcc4eab14f4aa9ace84f562b624))
* **auth:** 🐛 wait for the sign-in code exchange and drop old hosts ([1cefe2b](https://github.com/115jon/yap/commit/1cefe2b4fd30d7de7a18431610ea05b5450a2e4f))
* **mobile:** bottom sheets use native TrueSheet ([905045b](https://github.com/115jon/yap/commit/905045b070fe9b5ae0eed3126415492a68c138c3))

## [3.10.0](https://github.com/115jon/ralph-meet/compare/v3.9.0...v3.10.0) (2026-11-03)


### Features

* **brand:** ✨ rename the app to yap with a pixel dog mark ([9779e3c](https://github.com/115jon/ralph-meet/commit/9779e3c77216b3060cce802c46d255a12cd2b19a))
* **brand:** ✨ rename the app to yap with a pixel dog mark ([d646565](https://github.com/115jon/ralph-meet/commit/d64656580721cc9c5afb3d0884e9eda775fc06f4))
* **desktop:** ✨ install as yap and clean up ralph meet installs ([102ca30](https://github.com/115jon/ralph-meet/commit/102ca302302fb235f5fc5414772930258e9ff615))
* **desktop:** ✨ install as yap and clean up ralph meet installs ([f1c212b](https://github.com/115jon/ralph-meet/commit/f1c212b27fc5429b1f61f3930426a23309d4649b))
* **installer:** restyle setup to match the app's design system ([89f0266](https://github.com/115jon/ralph-meet/commit/89f0266f889e99928df9a4c6add2ea80d783daed))
* **web:** ✨ move the public home to yap.115jon.com ([48c18bf](https://github.com/115jon/ralph-meet/commit/48c18bfdd81328f61b68aeaf6f96cd71e364d9c1))
* **web:** ✨ move the public home to yap.115jon.com ([2d825f3](https://github.com/115jon/ralph-meet/commit/2d825f33622a3de26cbf2fbecd1f5f6ebba09337))


### Bug Fixes

* **installer:** 🐛 keep setup open while it works and let errors scroll ([7cc9572](https://github.com/115jon/ralph-meet/commit/7cc9572010288e88aa8283960adad347c21509b4))
* **installer:** 🐛 relaunch after a failed install only when silent ([57d2d35](https://github.com/115jon/ralph-meet/commit/57d2d35a12bb91149d5963148ff7f6c0523de9b2))

## [3.9.0](https://github.com/115jon/ralph-meet/compare/v3.8.0...v3.9.0) (2026-11-02)


### Features

* **desktop:** ✨ keep the signed vulkan layer registered like obs ([d79295b](https://github.com/115jon/ralph-meet/commit/d79295bd9297e010931b61c57e6731794631ccda))
* **desktop:** keep the signed vulkan capture layer registered like obs ([0fbe5ad](https://github.com/115jon/ralph-meet/commit/0fbe5ad1d1912e36f720ff0c219727e89c11c430))


### Bug Fixes

* **desktop:** 🐛 reveal the window when the app is launched again ([a37c2c7](https://github.com/115jon/ralph-meet/commit/a37c2c7a20b07f79a4dbde5d4af5364ba5b8701f))
* **desktop:** bring the window back when the app is launched again ([5943851](https://github.com/115jon/ralph-meet/commit/594385187e21c8417dff187691899cdf252b70fc))
* **installer:** 🐛 keep shortcuts and relaunch after a failed install ([55ba1d0](https://github.com/115jon/ralph-meet/commit/55ba1d009baa456e8a35bbca3431914be7a23a1a))
* **installer:** 🐛 require the capture hook at its signed path ([ef59dd3](https://github.com/115jon/ralph-meet/commit/ef59dd3796e35b316c6084a144cd1ee053e15dbe))
* **installer:** install 3.8 again and keep the app when an install fails ([4053939](https://github.com/115jon/ralph-meet/commit/4053939affcdfe6754fb762291949b80b7646610))

## [3.8.0](https://github.com/115jon/ralph-meet/compare/v3.7.0...v3.8.0) (2026-11-02)


### Features

* **calls:** ✨ ring phones by push and record call outcomes ([3e14207](https://github.com/115jon/ralph-meet/commit/3e1420757e0ea3a4901d6bb61157211473c20428))
* **calls:** DM calls ring phones natively ([3f9f95c](https://github.com/115jon/ralph-meet/commit/3f9f95c114ed8920bc768a129e290c8972c37ed6))
* **desktop:** ✨ inject the obs-signed capture hook by default ([47fb58c](https://github.com/115jon/ralph-meet/commit/47fb58c45e431be1a30affdd541155f2165382cc))
* **desktop:** inject the OBS-signed capture hook by default ([b40d0b7](https://github.com/115jon/ralph-meet/commit/b40d0b73e60cfbc1dd7b0a336e287144b5c34855))
* **mobile:** ✨ add per-user volume, call chat, soundboard and pip ([14640df](https://github.com/115jon/ralph-meet/commit/14640dfd0f8ab7e570e550dac428271555f368aa))
* **mobile:** ✨ ring for dm calls like a phone ([5b8342c](https://github.com/115jon/ralph-meet/commit/5b8342c9f1c60bf3e08e66722b68de5b33f08601))
* **mobile:** call screen gets per-user volume, chat, soundboard, PiP and landscape ([bf7d829](https://github.com/115jon/ralph-meet/commit/bf7d829f377aebf5edbe68d99dde5c9f0fb4bdb9))
* **settings:** ✨ add the game capture hook setting and hook stats ([6c8c0b9](https://github.com/115jon/ralph-meet/commit/6c8c0b9aae6aae03bb5e4c5447ea90c9608f9b08))


### Bug Fixes

* **desktop:** 🐛 one owner for window reveal, links and settings ([13f23ef](https://github.com/115jon/ralph-meet/commit/13f23ef68f89f038fbea54156a212c1d8334fd05))
* **desktop:** 🐛 pace wgc capture and scope the vulkan layer to shares ([eea1a69](https://github.com/115jon/ralph-meet/commit/eea1a69eb713c373a9a099364c43374e150214c8))
* **desktop:** 🐛 report hook fallback reason and skip anti-cheat games ([cf865f5](https://github.com/115jon/ralph-meet/commit/cf865f5cd12b7703db3201c9bd7a13a48000301b))
* **desktop:** 🐛 restore the line breaks in the vulkan layer log line ([57e9de5](https://github.com/115jon/ralph-meet/commit/57e9de51279e0e3611b733a90e5e326fc6272462))
* **desktop:** 🐛 set the wgc update floor below the frame interval ([abca31b](https://github.com/115jon/ralph-meet/commit/abca31ba330772f896b37c25559da1748da2800c))
* **desktop:** 🐛 stop crashing on quit with a browser still open ([9d33b00](https://github.com/115jon/ralph-meet/commit/9d33b0053a0bc3275b31e213107be00814f65972))
* **desktop:** one owner for window reveal, deep links and settings ([e3880f5](https://github.com/115jon/ralph-meet/commit/e3880f509cd51618a225b989c1e61d2c9990ebb0))
* **desktop:** pace WGC to the share fps and register the Vulkan layer only during hook shares ([fe67a1a](https://github.com/115jon/ralph-meet/commit/fe67a1a2f8a62b0b6999faf398927b92c48610c8))
* **desktop:** report hook fallback reason and skip anti-cheat games ([83b188f](https://github.com/115jon/ralph-meet/commit/83b188ff2f30b1146f9bb927f59bf0ef904fe840))
* **desktop:** stop crashing on quit with a browser still open ([0c0100a](https://github.com/115jon/ralph-meet/commit/0c0100a7af008706a8aa2d93ebedf45186cfb0e1))
* **mobile:** 🐛 fill the screen with the drawer when no chat is open ([c0e9722](https://github.com/115jon/ralph-meet/commit/c0e972244b3d332dd229df6dc5ef2fca588567da))
* **mobile:** 🐛 let bottom sheets drag to close and expand ([59c4623](https://github.com/115jon/ralph-meet/commit/59c4623f5ff08cd1bdd5e9fcc6039e9a1da5ce37))
* **mobile:** bottom sheets drag to close and expand ([4efd918](https://github.com/115jon/ralph-meet/commit/4efd918b026e387ad392066f980ac93107046571))
* **mobile:** full-width drawer when no chat is open ([78a0d5d](https://github.com/115jon/ralph-meet/commit/78a0d5d2134a6948f51d9fd235aedc9bbcdb9759))
* **voice:** 🐛 announce native screen shares in a form viewers can pull ([fc3c12c](https://github.com/115jon/ralph-meet/commit/fc3c12cffb58dadb4d0ff81c0b13ab31da2554e6))
* **voice:** 🐛 identify again after an expired voice token is refused ([668ef3a](https://github.com/115jon/ralph-meet/commit/668ef3a837605064ca53c90cf50878647ef5596d))
* **voice:** 🐛 keep one voice session per user and reap stale ones ([cce491b](https://github.com/115jon/ralph-meet/commit/cce491b8e8033272a14d295e80d8a5bd66acad6e))
* **voice:** 🐛 keep participants held for resume in room rosters ([5d3c383](https://github.com/115jon/ralph-meet/commit/5d3c383ebc9a619087ef0063601d0eac688ea420))
* **voice:** 🐛 refuse reaped participants and end membership on leave ([b1bf445](https://github.com/115jon/ralph-meet/commit/b1bf44543082fae323fdce96f0362f1014729ecf))
* **voice:** 🐛 send the full roster on a voice credential refresh ([04a89fb](https://github.com/115jon/ralph-meet/commit/04a89fbdb1e8d835b61e50cb095ed0b3be6671f1))
* **voice:** desktop native screen shares can be watched on web and mobile ([85ae3b8](https://github.com/115jon/ralph-meet/commit/85ae3b8221e550341a126405889294651cfc9fe9))
* **voice:** one voice session per user, and stale sessions are reaped ([d8645a3](https://github.com/115jon/ralph-meet/commit/d8645a3c51224e316d6879daade1179bcb15ad2c))
* **voice:** viewers keep a screen share whose sharer is reconnecting ([5762a38](https://github.com/115jon/ralph-meet/commit/5762a387b4aa93f7d4d3eccda8138980d8c4891c))

## [3.7.0](https://github.com/115jon/ralph-meet/compare/v3.6.0...v3.7.0) (2026-11-01)


### Features

* **desktop:** ✨ add a native root launcher stub ([85be7fa](https://github.com/115jon/ralph-meet/commit/85be7fa3f42bb817c2ff527fe56ddeb3d80b087a))
* **desktop:** ✨ relaunch via the root stub and set the window aumid ([19d5ffe](https://github.com/115jon/ralph-meet/commit/19d5ffe1e615d6e9b29d9d1ee3759526264642e7))
* **desktop:** launch through a native root stub like Squirrel ([3e7049b](https://github.com/115jon/ralph-meet/commit/3e7049bf3dfe52f1de2c4004fcdd18b0559bb9f4))
* **installer:** ✨ install the root stub and point entry points at it ([18bb5e3](https://github.com/115jon/ralph-meet/commit/18bb5e3bbe37982734726ef0511e2c319b991eeb))
* **mobile:** markdown, swipe pager, pickers, people, links and native notifications ([3e26f01](https://github.com/115jon/ralph-meet/commit/3e26f01e84483455e803b144aa820f90604363b7))
* **voice:** ✨ fall back to cef capture when native share drops ([0aaa430](https://github.com/115jon/ralph-meet/commit/0aaa4307728c4fb514e81a4eb9510ce016bb9c69))

## [3.6.0](https://github.com/115jon/ralph-meet/compare/v3.5.1...v3.6.0) (2026-11-01)


### Features

* **dev:** ✨ add sound audition fixture ([76736bf](https://github.com/115jon/ralph-meet/commit/76736bf2c9cacb59a4d8e7ccc9994fc8a980af8e))
* **settings:** ✨ add experimental custom sounds card ([d95e10d](https://github.com/115jon/ralph-meet/commit/d95e10d7b20b13d43a8a83e2e5f0fe99663dc9b6))
* **sounds:** ✨ play imported custom sounds and keep built-ins exact ([e7354b1](https://github.com/115jon/ralph-meet/commit/e7354b1ebc9b3fdcd406cdf8d7e789558ec95e1f))
* **sounds:** gated sound engine with exact built-ins and experimental custom sounds ([88c9eea](https://github.com/115jon/ralph-meet/commit/88c9eea6eb7628f5f2dc0cd6776e1ad46843b930))


### Bug Fixes

* **desktop:** 🐛 regenerate app icons edge to edge with all ico sizes ([9c2b26b](https://github.com/115jon/ralph-meet/commit/9c2b26bcc6758f93b0d20a4ab1a75b764ca9d166))
* **desktop:** 🐛 save window geometry as it changes and clamp restore ([b7377c4](https://github.com/115jon/ralph-meet/commit/b7377c42add88855173e764e7226e614db985f6c))
* **desktop:** persist window geometry and regenerate app icons ([ff1703e](https://github.com/115jon/ralph-meet/commit/ff1703e8d5ddd8076c933d8c3c27ca92434a4c41))
* **dev:** 🐛 make the dev server port configurable with a busy-port hint ([d05af37](https://github.com/115jon/ralph-meet/commit/d05af37b61008176733263d6072795b6903288f3))
* **dev:** make the dev server port configurable with a busy-port hint ([5e53cfe](https://github.com/115jon/ralph-meet/commit/5e53cfe823043c426cf4c929e8da0b0469c3e0eb))
* **listen-together:** 🐛 recover playback by what the stream route says ([d35410b](https://github.com/115jon/ralph-meet/commit/d35410bdb2ce60b44307e94cefdaa515387da112))
* **listen-together:** 🐛 refresh a refused stream once and name failures ([55cc747](https://github.com/115jon/ralph-meet/commit/55cc747872ce9541f17644dba6cc4ae1f3c4351f))
* **listen-together:** 🐛 resolve youtube audio that plays to the end ([e4671fc](https://github.com/115jon/ralph-meet/commit/e4671fc967c71b9d4b5615a955a8e9aa5724e900))
* **listen-together:** play YouTube audio that streams to the end ([3580faf](https://github.com/115jon/ralph-meet/commit/3580faf16ad86d27cf2d00cbfe5efd64d481a9e7))
* **sounds:** 🐛 gate every ui sound on the master switch ([889dc8b](https://github.com/115jon/ralph-meet/commit/889dc8b687cd080f69d43413b365878fe15a2250))

## [3.5.1](https://github.com/115jon/ralph-meet/compare/v3.5.0...v3.5.1) (2026-11-01)


### Bug Fixes

* **desktop:** 🐛 keep overlays below the title bar ([258dbcd](https://github.com/115jon/ralph-meet/commit/258dbcdbec14de9c574e21950e315d35947ecf8b))
* **desktop:** keep overlays below the title bar ([e45a265](https://github.com/115jon/ralph-meet/commit/e45a2655437d2b89bcec3a5e3a4d763893ea0819))


### Performance Improvements

* **installer:** ⚡️ pack the desktop payload with lzma from one manifest ([2c5dd32](https://github.com/115jon/ralph-meet/commit/2c5dd32adc1cd4a914e95cccc0474ee4286177b8))
* **installer:** pack the desktop payload with lzma from one manifest ([e5e55e7](https://github.com/115jon/ralph-meet/commit/e5e55e7ef199aa9a5330d37d2f7dea053fd69968))

## [3.5.0](https://github.com/115jon/ralph-meet/compare/v3.4.0...v3.5.0) (2026-11-01)


### Features

* **embeds:** ✨ route tikwm and blocked tiktok calls via egress proxy ([d0a06f9](https://github.com/115jon/ralph-meet/commit/d0a06f9b338a67ae11071087f0d336f0ef062a33))
* **embeds:** route tikwm and blocked tiktok calls via the egress proxy ([0eeb8fe](https://github.com/115jon/ralph-meet/commit/0eeb8fe8817ae4f090b94467b9937fa385b76c25))


### Bug Fixes

* **embeds:** 🐛 resolve age-gated tiktoks and stop hammering providers ([6479a02](https://github.com/115jon/ralph-meet/commit/6479a0289a3d319bb597d7e96eeab4a611b24522))
* **embeds:** resolve age-gated tiktoks, stop hammering providers, theme the error states ([f1b80e1](https://github.com/115jon/ralph-meet/commit/f1b80e192f2bdd5a31e53967df0de5c19c3beb5a))

## [3.4.0](https://github.com/115jon/ralph-meet/compare/v3.3.0...v3.4.0) (2026-11-01)


### Features

* **mobile:** ✨ attach from an in-app tray like discord ([db16e91](https://github.com/115jon/ralph-meet/commit/db16e912a6a0fcef4a4d820d5f0fc067446c6075))
* **mobile:** ✨ join voice channels over partytracks ([162918b](https://github.com/115jon/ralph-meet/commit/162918b34add7ae65ab50176e206844e4ebcce48))
* **mobile:** ✨ keep voice calls alive in the background ([71076e3](https://github.com/115jon/ralph-meet/commit/71076e39832efcb91cb9afb95679c16d85dd0267))
* **mobile:** ✨ play gifs and video embeds in chat ([38698fc](https://github.com/115jon/ralph-meet/commit/38698fc501331f748d139e409180f655d897dfd8))
* **mobile:** ✨ publish camera and screen share in calls ([476eb54](https://github.com/115jon/ralph-meet/commit/476eb5466de54d4953de6dd8ec00ef14e78e46f0))
* **mobile:** ✨ register for push and open conversations from them ([60d72d9](https://github.com/115jon/ralph-meet/commit/60d72d9c83eb85c1cec63324e8af0f8a3aac9544))
* **mobile:** ✨ replace the tab bar with a server rail and your panel ([ba915a6](https://github.com/115jon/ralph-meet/commit/ba915a61f71c704045cf6c265c1e512146d00c98))
* **mobile:** ✨ scaffold the expo android app with the floating app bar ([74642a9](https://github.com/115jon/ralph-meet/commit/74642a921f9b30957c29bf1ed56f79afba47d111))
* **mobile:** ✨ send messages and add dms and activity ([88ea584](https://github.com/115jon/ralph-meet/commit/88ea584c7413fb305723503ae665cd7e7c0436f0))
* **mobile:** ✨ show real servers, channels and read-only chat ([a365dce](https://github.com/115jon/ralph-meet/commit/a365dce119ffe395972ecd99d90db3cdbfb67b80))
* **mobile:** ✨ sign in with a kova device code ([c8c6c0d](https://github.com/115jon/ralph-meet/commit/c8c6c0db4534d151498027545469708994f90299))
* **mobile:** ✨ watch video in calls and add call settings ([16b77f8](https://github.com/115jon/ralph-meet/commit/16b77f8f718938a06722d0e831fb38c1000e79f3))
* **mobile:** animated GIFs and playable video embeds ([9c4f3c0](https://github.com/115jon/ralph-meet/commit/9c4f3c04dc3691075f54c4da96e034f46e527a16))
* **mobile:** background calls with Telecom, CallStyle and audio routes ([87f3d07](https://github.com/115jon/ralph-meet/commit/87f3d07f33f81640957b52fba40765c0a183ad33))
* **mobile:** camera and screen share in calls, safer sign-out ([d8acd7b](https://github.com/115jon/ralph-meet/commit/d8acd7b36136f6aff3f34e292dbf2b36959bd17e))
* **mobile:** composer, message actions, DMs and activity ([5a7063b](https://github.com/115jon/ralph-meet/commit/5a7063b46b81cc1040fc29ca1756e91cee85881c))
* **mobile:** Discord-style attach tray ([7317a09](https://github.com/115jon/ralph-meet/commit/7317a09d1db92ae350e8647f364627e4a517c303))
* **mobile:** rail + your panel, animated media, camera/screen share, attach tray ([992ca4c](https://github.com/115jon/ralph-meet/commit/992ca4c1fa0613e0d71b7a2f8ffa7a945d65d13b))
* **mobile:** Ralph Meet Android app (Expo) with push and signed releases ([f469dcd](https://github.com/115jon/ralph-meet/commit/f469dcdf52f85bd2105d40101c5f821e1a9f042a))
* **mobile:** real servers, channel tree and read-only chat ([e841913](https://github.com/115jon/ralph-meet/commit/e841913afdd8c6670ddd2a6e0b988af60d48c856))
* **mobile:** sign in with a Kova device code ([fa5e4a0](https://github.com/115jon/ralph-meet/commit/fa5e4a0d281d095d6ba298612e38ca9985afc872))
* **mobile:** voice channels over the patched PartyTracks transport ([7723df8](https://github.com/115jon/ralph-meet/commit/7723df8c7afa116c8582281cd1be0a02bab4e716))
* **mobile:** watch video in calls, settings, mobile CI ([52f16aa](https://github.com/115jon/ralph-meet/commit/52f16aa3c3833017eaa935fe9aa323ae59e728c8))
* **push:** ✨ send fcm pushes for mentions, replies and dms ([7fbfeab](https://github.com/115jon/ralph-meet/commit/7fbfeab407fff8b91c6145208c1eb03e80cfe972))
* **push:** FCM push notifications for mentions, replies and DMs ([cb9c106](https://github.com/115jon/ralph-meet/commit/cb9c1064ce175e6f55e217edd41dcc3fb956036b))
* **voice:** ✨ add a spectral noise floor estimator ([96d6d49](https://github.com/115jon/ralph-meet/commit/96d6d49ab858baef244c7fba70d942528d9c8d80))
* **voice:** ✨ keep warm standby sessions for occupied voice channels ([e97fd89](https://github.com/115jon/ralph-meet/commit/e97fd89f516eb7a5c130f67626052fc0eb36e1df))
* **voice:** ✨ republish a track listeners cannot pull ([301ebeb](https://github.com/115jon/ralph-meet/commit/301ebebefba6f701af928198e7c61733ad191a6b))
* **voice:** ✨ time each voice join stage ([ffe8d99](https://github.com/115jon/ralph-meet/commit/ffe8d9928b52426ad96d9542f86cb732bc5ba075))


### Bug Fixes

* **auth:** 🐛 re-mint a revoked app token instead of hanging ([72839f8](https://github.com/115jon/ralph-meet/commit/72839f8454d226a2d0ec04a61b9821d5b6195bcc))
* **auth:** 🐛 sign the kova cookie out before switching accounts ([d935b8b](https://github.com/115jon/ralph-meet/commit/d935b8ba13fe05dce9f523c1fc3d02e32e6f46f4))
* **auth:** account switching, real sign-in methods, modals below the title bar ([cb35199](https://github.com/115jon/ralph-meet/commit/cb35199fb7e70c1a089839c81a58a26a6c1125e0))
* **auth:** re-mint a revoked app token instead of hanging on Reconnecting ([5445dd6](https://github.com/115jon/ralph-meet/commit/5445dd64b9e386fa521e06e9a467b384328637f0))
* **desktop:** 🐛 stop the screen picker's thumbnail batch on unmount ([cf75588](https://github.com/115jon/ralph-meet/commit/cf7558831b69bfc03d88c6ad029394f4a8559e42))
* **desktop:** stop the screen picker's thumbnail batch on unmount ([affa5ee](https://github.com/115jon/ralph-meet/commit/affa5eec75165fddfb9fb0e1e2de6bf810fe063e))
* **lint:** 🐛 guard unsafe optional chains and make three rules errors ([4d4abf8](https://github.com/115jon/ralph-meet/commit/4d4abf8edb28b592bdc4de292315fcb0e4bdc88a))
* **mobile:** 🐛 confirm a 401 before signing the user out ([34185e3](https://github.com/115jon/ralph-meet/commit/34185e3a4b2a61f305af0a01a30730782e8617b6))
* **mobile:** 🐛 default the api url to the web app's public url ([7fc44d8](https://github.com/115jon/ralph-meet/commit/7fc44d850060690d914e51d6f341631c47e31c1a))
* **mobile:** 🐛 show the handle in body type, not silkscreen caps ([105d3e6](https://github.com/115jon/ralph-meet/commit/105d3e646d17ff2f1e992ec37e56d0ad5f7de1a3))
* **realtime:** 🐛 pass the payload to voice leave and call end ([b255626](https://github.com/115jon/ralph-meet/commit/b255626ca2b11b334b9850b29c01f2ff621f8eaa))
* **realtime:** 🐛 skip tracks a restart left behind in voice ready ([d3c3241](https://github.com/115jon/ralph-meet/commit/d3c3241fb20657f00fa45bdaecb57d2b13a1b460))
* **realtime:** pass leave and call-end payloads; typecheck workerd tests ([5fe7451](https://github.com/115jon/ralph-meet/commit/5fe74516b55a0ea0f7a3b6dad2aee582bc7d1340))
* **settings:** 🐛 keep modals below the desktop title bar ([db2bc33](https://github.com/115jon/ralph-meet/commit/db2bc3366e043c6c517c0f403b11552c24c2fea2))
* **settings:** 🐛 show the real sign-in methods instead of ralph auth ([6af089c](https://github.com/115jon/ralph-meet/commit/6af089c2c1491808c656901bf2600fe8f150e16a))
* **voice:** 🐛 hold a pull until the peer connection is connected ([c354fe8](https://github.com/115jon/ralph-meet/commit/c354fe85c9e6be50af81a31619d9a639686e7d3f))
* **voice:** 🐛 keep isolated clicks from opening the gate ([556fbe0](https://github.com/115jon/ralph-meet/commit/556fbe0824d3f89f40c4d22dd1d12e28461c3669))
* **voice:** 🐛 keep warm standby private and idle ([e67ac9c](https://github.com/115jon/ralph-meet/commit/e67ac9cd2d5f483aeb285d41889ba4aed84f7f03))
* **voice:** 🐛 republish stale standby track on join ([1c40fed](https://github.com/115jon/ralph-meet/commit/1c40fed41ead14b9a8c000b31752a347e5312fd1))
* **voice:** 🐛 require a channel join for voice identify and pulls ([29c2079](https://github.com/115jon/ralph-meet/commit/29c2079fc881196e28c33113972c61a56ab76f81))
* **voice:** 🐛 retry a partytracks pull when its bulk request fails ([4099417](https://github.com/115jon/ralph-meet/commit/40994179463ecb00e28c2931265834858762d768))
* **voice:** hold a pull until the peer connection is connected ([2aa797d](https://github.com/115jon/ralph-meet/commit/2aa797d7d0e1f3ea53806060b567794d4388cb24))
* **voice:** republish stale standby track on join ([811a3d3](https://github.com/115jon/ralph-meet/commit/811a3d39b87d67b3ef9b1b06890eda029ab7b4e8))
* **voice:** require a channel join for voice identify and pulls ([5b0299b](https://github.com/115jon/ralph-meet/commit/5b0299b9e288dac6d03f43644a5b4642b11ef733))
* **voice:** retry failed partytracks pulls and skip stale tracks after a restart ([ff9ad73](https://github.com/115jon/ralph-meet/commit/ff9ad734264e01c99b6ca6eb0ad1fbd342084c87))


### Performance Improvements

* **app:** ⚡️ load the call stack, chat store and panels only when needed ([bf194fb](https://github.com/115jon/ralph-meet/commit/bf194fbfa1298a9c2440885b817ba69664d806bb))
* **app:** lazy-load the call stack, chat store and panels ([74d6f83](https://github.com/115jon/ralph-meet/commit/74d6f83c3cc07daf174b119f18ed3dbe096653d7))
* **realtime:** ⚡️ retry waiting sockets once the server is reachable ([8f4dfb0](https://github.com/115jon/ralph-meet/commit/8f4dfb06772fd423d5952fea22360bbf057dbd6d))
* **voice:** ⚡️ build the gated processor while the gateway connects ([bd66d0f](https://github.com/115jon/ralph-meet/commit/bd66d0f62819dc3a6bb33818e4e0c8f16e501f98))
* **voice:** ⚡️ gate the mic in the audio graph with a 20 ms lookahead ([125457d](https://github.com/115jon/ralph-meet/commit/125457d62ced99fb00aef7a0fc4c18e6b774f193))
* **voice:** ⚡️ identify on the voice socket from the ticket bootstrap ([3c08c01](https://github.com/115jon/ralph-meet/commit/3c08c0123378c6320ffa2214b425053603e7e688))
* **voice:** ⚡️ retry early partytracks pulls from 100 ms ([2519c70](https://github.com/115jon/ralph-meet/commit/2519c7051cf9ce64030a40af6bcdac410ca733e9))
* **voice:** ⚡️ send 10 ms opus frames ([0973b0c](https://github.com/115jon/ralph-meet/commit/0973b0c046c23f05ebdfec66c588320061b140e0))
* **voice:** ⚡️ skip the rtp wait and send ice with the socket ticket ([1d23263](https://github.com/115jon/ralph-meet/commit/1d232630147535f02a7ff760fa24213f83db2985))
* **voice:** cut mouth-to-ear latency from about 170 to 100 ms ([83b28e6](https://github.com/115jon/ralph-meet/commit/83b28e6c4c381c1d42b96e732fd4cb5f12c9a9c7))

## [3.3.0](https://github.com/115jon/ralph-meet/compare/v3.2.0...v3.3.0) (2026-10-30)


### Features

* **auth:** ✨ restyle access pages on a shared public frame ([ffb1044](https://github.com/115jon/ralph-meet/commit/ffb1044dc28cc576b2e3bab6677c43b6fdca23aa))
* **calls:** ✨ rebuild the dm call region on the shared dock ([15af009](https://github.com/115jon/ralph-meet/commit/15af0092c5288c7d0627bff8e57a58add1d2085f))
* **chat:** ✨ confirm copy actions with a toast ([259029f](https://github.com/115jon/ralph-meet/commit/259029f94e908d29e08991caba77ad33b23ac256))
* **chat:** ✨ fit phone list pages to the 48px header and row recipe ([55c4cb1](https://github.com/115jon/ralph-meet/commit/55c4cb181cd6a1da763f6d15d7e053c9fd9c5cbd))
* **chat:** ✨ open context menus as action sheets on long press ([9c92770](https://github.com/115jon/ralph-meet/commit/9c9277009cf574581c19636ea4d024c2a7475624))
* **chat:** ✨ restyle the app shell, settings and profiles ([9dc84b3](https://github.com/115jon/ralph-meet/commit/9dc84b34cdc1f8a7c9c09d4459b4cb560b79f3e4))
* **chat:** ✨ wake gateway on resume and show connection states ([e13c509](https://github.com/115jon/ralph-meet/commit/e13c5090e9f3bca20abb9c6dfd267b47ab14de63))
* **collectibles:** ✨ accept catalog pushes from an external fetcher ([2cadb49](https://github.com/115jon/ralph-meet/commit/2cadb4941076c18e0f1cfc9c449fd17444ec0643))
* **collectibles:** ✨ add per-type pickers with live previews ([a2ce191](https://github.com/115jon/ralph-meet/commit/a2ce191d992dacf414e714e0e524c409530df92f))
* **command-menu:** ✨ show avatars, icons and key hints in the switcher ([7998ec7](https://github.com/115jon/ralph-meet/commit/7998ec7b740eba65b92defd249fe76ca1db8f962))
* **desktop:** ✨ restyle the desktop shell and handle window occlusion ([4188a3a](https://github.com/115jon/ralph-meet/commit/4188a3a759e2744dd6d3dfb110d1ea964762234b))
* **dev:** ✨ add overlay fixtures for dialogs, panels and popovers ([7544ce5](https://github.com/115jon/ralph-meet/commit/7544ce54ccc29e34f517b843a620bb218aeb0484))
* **dev:** ✨ add screen-share and listen-together fixture surfaces ([4970c3b](https://github.com/115jon/ralph-meet/commit/4970c3b7d101ddf0fd7262b84c84383b62d74f9b))
* **dev:** ✨ add settings and profile fixtures with a fetch stub ([1bb9a28](https://github.com/115jon/ralph-meet/commit/1bb9a28920a9e749dbcd9ac8b250d38cc52d0bfc))
* **dev:** ✨ add the remaining settings and profile fixture states ([357beda](https://github.com/115jon/ralph-meet/commit/357beda76ce34f5a8f89d53a70cb5599d5b08f0a))
* **dev:** ✨ fill the listen-together fixture with covers and results ([cdde640](https://github.com/115jon/ralph-meet/commit/cdde640140a3f81df6406081be936d30a4555b5e))
* **errors:** ✨ add describeapierror so server messages stay off screen ([18aba39](https://github.com/115jon/ralph-meet/commit/18aba3905de42f3bab1ef134f0d64ee76f604827))
* **home:** ✨ put screen share and listen together on the product stage ([1a41de0](https://github.com/115jon/ralph-meet/commit/1a41de066cc3893a395fe84d2d4323241fefb239))
* **home:** ✨ recapture listen together cropped to the panel ([17aeed4](https://github.com/115jon/ralph-meet/commit/17aeed4d6ff5f9ef970cc7b32ef5bc3b986d23bf))
* **home:** ✨ redesign the landing page and regenerate screenshots ([d95a8f5](https://github.com/115jon/ralph-meet/commit/d95a8f50ccd630f776bb852481d3dc0dacaf291f))
* **home:** ✨ redesign the landing page around a live dither field ([0373b07](https://github.com/115jon/ralph-meet/commit/0373b07b87136cee28e224d586ba47788ddb5a5a))
* **icons:** ✨ add fill weights for nav and permission icons ([9fb4522](https://github.com/115jon/ralph-meet/commit/9fb4522dee18badf75453573a86662c0eb3900b6))
* **profile:** ✨ play profile effects once and label account rows ([3ff2db2](https://github.com/115jon/ralph-meet/commit/3ff2db2c658adb36c2bf4b114d382b6d9d6b4afb))
* **profile:** ✨ rebuild the profile editor inside one dialog frame ([b3907e5](https://github.com/115jon/ralph-meet/commit/b3907e5fba3f5f8798001c1579215576ac921c19))
* **profile:** ✨ resolve unset profile colours to theme tokens ([f289718](https://github.com/115jon/ralph-meet/commit/f2897184cd29cec8e06a85d028296806ff7d5558))
* **profile:** ✨ show profiles as a solid draggable drawer on phones ([6d13c14](https://github.com/115jon/ralph-meet/commit/6d13c140d680e05734be11d4a19a6fa36ca5b020))
* **search:** ✨ add filtered message search scoped to visible channels ([2c44d95](https://github.com/115jon/ralph-meet/commit/2c44d951bf789b11256abd8727c01f37f5eee543))
* **search:** ✨ redesign search as a docked panel and phone page ([003fa91](https://github.com/115jon/ralph-meet/commit/003fa91134864dfdb6a291742d1734cbbe96d186))
* **settings:** ✨ add camera loading, no-camera and no-access states ([b5acdb7](https://github.com/115jon/ralph-meet/commit/b5acdb762ec7069cf928b54dbeb9fe7299747def))
* **settings:** ✨ add mic loading, access and empty states ([38796d3](https://github.com/115jon/ralph-meet/commit/38796d31677c64b07142f6ea58bd9338dd55f1de))
* **settings:** ✨ confirm before clearing a soundboard trigger ([d02af2f](https://github.com/115jon/ralph-meet/commit/d02af2f3ebddc23bd7c948f4eee0c0c857b3269a))
* **settings:** ✨ extract the settings workbench and move studio onto it ([cec7f32](https://github.com/115jon/ralph-meet/commit/cec7f323eab2b5ca480d3f6f8d4d086c5e3e4bde))
* **settings:** ✨ move claim account into the account panel ([daabc38](https://github.com/115jon/ralph-meet/commit/daabc3808e21f8e4b7bc5dd7787545ab553606c1))
* **settings:** ✨ open settings from one host and add a mobile tab bar ([26a9140](https://github.com/115jon/ralph-meet/commit/26a9140e7b878c3f4356f1d6c1c9605e86d9d649))
* **settings:** ✨ rebuild channel settings with named permission radios ([46de007](https://github.com/115jon/ralph-meet/commit/46de0075380cf413a110cbc0b1c619f43b0aabe0))
* **settings:** ✨ rebuild server settings on the workbench ([a75485a](https://github.com/115jon/ralph-meet/commit/a75485a13c394df6c059d453cb9145182874f392))
* **settings:** ✨ rebuild settings with row search and deep links ([cd83ca6](https://github.com/115jon/ralph-meet/commit/cd83ca6b4d5901026b902b81e9727f7c0a0eb2f5))
* **shop:** ✨ redesign the shop around collections and previews ([ea4e519](https://github.com/115jon/ralph-meet/commit/ea4e519f83834cf3bb450131824856a466369c28))
* **theme:** ✨ add per-theme contrast tokens and unify the accent ([f9e82ad](https://github.com/115jon/ralph-meet/commit/f9e82add120265c72d1c703d180ea31af62c77c8))
* **ui:** ✨ add a responsive confirm dialog ([f9c5759](https://github.com/115jon/ralph-meet/commit/f9c575923079ad0d2ab77c0865c4a23b7e92e45b))
* **ui:** ✨ add a toast primitive on sonner and mount it at the root ([2c9f6a9](https://github.com/115jon/ralph-meet/commit/2c9f6a97730dfc3c786df51cfc1bc02db3800db0))
* **ui:** ✨ add one dock state recipe for every voice control ([7c7cfb0](https://github.com/115jon/ralph-meet/commit/7c7cfb035f945f2b0202cc5074ed65652d633abd))
* **ui:** ✨ add phosphor icon adapter with bold and fill states ([1677292](https://github.com/115jon/ralph-meet/commit/16772921b3fd3ef6886b3ef04e3a3db11b7c4357))
* **ui:** ✨ add popover, menu, sheet and side panel primitives ([744eb24](https://github.com/115jon/ralph-meet/commit/744eb247c53dda2fa9e875a3dfb4632d04317a73))
* **ui:** ✨ add poster design tokens, foundation css and primitives ([277ddcb](https://github.com/115jon/ralph-meet/commit/277ddcb71240aa5445fb6097dcca7b55db94341e))
* **ui:** ✨ add sessions, keyboard and key icon concepts ([056b458](https://github.com/115jon/ralph-meet/commit/056b4582bc0c98efa4d6d299eb2a6a959f65f0ad))
* **ui:** ✨ add vaul drawer, action sheet and safe-area foundation ([040684f](https://github.com/115jon/ralph-meet/commit/040684fbef508b615facaefa6cb305b7142e0415))
* **ui:** ✨ restyle primitives to quiet pro with real switches ([771c030](https://github.com/115jon/ralph-meet/commit/771c030221cacecf132ac087b418092fba9cd808))
* **ui:** ✨ turn modals and pickers into drawers on phones ([322fe0e](https://github.com/115jon/ralph-meet/commit/322fe0e342721e67a62ce89d43dea3238ede1733))
* **ui:** poster redesign, connection UX and mobile fixes ([12e3a8d](https://github.com/115jon/ralph-meet/commit/12e3a8d27ca6f27eb53b5a85aab9f3ce6c38787e))
* **voice:** ✨ add a floating player shell that snaps to corners ([bbf9c17](https://github.com/115jon/ralph-meet/commit/bbf9c170686784c5df094786a8919885c7170337))
* **voice:** ✨ explain where screen sharing can't run ([8b8b8f3](https://github.com/115jon/ralph-meet/commit/8b8b8f39d31663689905f4151ad86fd0e9c387bd))
* **voice:** ✨ fit the dock and stage to phones and narrow columns ([d794e73](https://github.com/115jon/ralph-meet/commit/d794e734f5e535b35dbc0b66cc8e8d8e047d69aa))
* **voice:** ✨ restyle voice, streams and listen together ([05cd8d0](https://github.com/115jon/ralph-meet/commit/05cd8d051bf7c1655e00e766dc518c35d0b1a5a6))


### Bug Fixes

* **a11y:** 🐛 name the listen together result actions menu ([d977ace](https://github.com/115jon/ralph-meet/commit/d977ace14f5c85fa0651d29bfaec050103ed91f7))
* **a11y:** 🐛 name the media viewer and pad it below the safe area ([d0c2801](https://github.com/115jon/ralph-meet/commit/d0c2801e7219061aeedc4364e15cbb4687935314))
* **a11y:** 🐛 rove settings tabindex and keep radix dialog title id ([92de8d4](https://github.com/115jon/ralph-meet/commit/92de8d4b829ddc57251f678ef660efaca3a9b5c8))
* **a11y:** 🐛 show a focus edge on the command menu input ([cfe5098](https://github.com/115jon/ralph-meet/commit/cfe5098709d38af12c1a95d1d84279e147917dba))
* **a11y:** 🐛 stop typing dots under reduced motion ([d923861](https://github.com/115jon/ralph-meet/commit/d9238618d5fdd546f2e4654d86e0116db5a8efad))
* **api:** 🐛 log expected 401 and 404 responses at debug level ([a6326df](https://github.com/115jon/ralph-meet/commit/a6326dfd8624df49d46f172cdc94c55e725a531b))
* **auth:** 🐛 move kova --ra tokens out of the coarse-pointer query ([877bd12](https://github.com/115jon/ralph-meet/commit/877bd1279c11b33c20761e87338f3f363979259d))
* **avatar:** 🐛 give the frame editor zoom row room on phones ([938391e](https://github.com/115jon/ralph-meet/commit/938391e7f52f9f70cd27e90ad5fed73710eb69a7))
* **call:** 🐛 make decline a destructive tint in the dm call lobby ([cc1ad5b](https://github.com/115jon/ralph-meet/commit/cc1ad5b815593d2bf93cd19af043529340def028))
* **chat:** 🐛 align upload sound, touch fields and layers with quiet pro ([d497bf2](https://github.com/115jon/ralph-meet/commit/d497bf2fee87a898797ef3d71757905034ed9438))
* **chat:** 🐛 bring empty, loading and error states onto the 14.x anatomy ([4e387c5](https://github.com/115jon/ralph-meet/commit/4e387c5127ebe5184f60c8aaa33d1ebee4583262))
* **chat:** 🐛 fit friends tabs at 768 and stop showing raw errors ([d39629b](https://github.com/115jon/ralph-meet/commit/d39629bdd68295cc172715c641d6171ea8b3c963))
* **chat:** 🐛 give channel kinds their own glyphs ([4ce7f21](https://github.com/115jon/ralph-meet/commit/4ce7f21ea577e61696408b8d8c036ef5d2d51e18))
* **chat:** 🐛 hide leave server and drop coming-soon stream items ([dd8cb49](https://github.com/115jon/ralph-meet/commit/dd8cb4964335a7ed795f9f8e702333c2b69e1f5f))
* **chat:** 🐛 keep the friends title whole when tabs crowd the header ([a2f4cf8](https://github.com/115jon/ralph-meet/commit/a2f4cf8f78d871898c81cf4e3861ec2f488e8abc))
* **chat:** 🐛 make hover-only actions reachable on touch ([8d68c07](https://github.com/115jon/ralph-meet/commit/8d68c07e999d1ede802fecf62de1c4e38f4564bd))
* **chat:** 🐛 replace native confirm, alert and prompt with dialogs ([f914e72](https://github.com/115jon/ralph-meet/commit/f914e72c9956648eaf174f332e7f2366658cd8ef))
* **chat:** 🐛 reveal grouped message times on tap ([d2d8204](https://github.com/115jon/ralph-meet/commit/d2d82046e9c509c71829b0b709eaf153edcb75bb))
* **chat:** 🐛 size image grids by aspect ratio and clear media leftovers ([e62ac5e](https://github.com/115jon/ralph-meet/commit/e62ac5eb3d36371eb4f8d327c7c8279d068c32cc))
* **chat:** 🐛 tighten message rows and composer to the quiet pro recipe ([f46b87e](https://github.com/115jon/ralph-meet/commit/f46b87ee9778ca46a2f1935bbb9f666157854cdd))
* **collectibles:** 🐛 harden catalog sync and restrict manual refresh ([e5f52e4](https://github.com/115jon/ralph-meet/commit/e5f52e403c9f1a11cf5464379ec456265b7fc8d9))
* **collectibles:** 🐛 load bundle frame art from the frame item sku ([5127a48](https://github.com/115jon/ralph-meet/commit/5127a48e2a7a5bc6b871acb7fb315c2cc228f438))
* **copy:** 🐛 align default and share page titles with the landing ([268dd8d](https://github.com/115jon/ralph-meet/commit/268dd8d5903a5486dc469352b60bbc2f6b083c8f))
* **dev:** 🐛 open the connection details popover in voice dock fixtures ([ab71481](https://github.com/115jon/ralph-meet/commit/ab71481134bb430229df0f8a7f2293ee4aaea0f8))
* **dev:** 🐛 seed fixture stores in a layout effect, not during render ([2a8de74](https://github.com/115jon/ralph-meet/commit/2a8de74f140d7faca6708ea5028cb4c5d5512405))
* **dev:** 🐛 seed named devices and add per-panel settings fixtures ([85000ce](https://github.com/115jon/ralph-meet/commit/85000ce3f41e37abe9cc72effa860f3fe90e20d4))
* **dev:** 🐛 show the reconnect overlay in fixtures and pad its safe area ([59e2088](https://github.com/115jon/ralph-meet/commit/59e2088d8ca9a4d6af3659d70e9582b02bc7c6d8))
* **embeds:** 🐛 cache social media lookups by signature expiry ([51b862b](https://github.com/115jon/ralph-meet/commit/51b862bf3fad1cee7131365e4b1e3be82eb51631))
* **embeds:** 🐛 classify embed failures and cache resolved links ([2e5b455](https://github.com/115jon/ralph-meet/commit/2e5b455399a84749ee9536685db5f896eaf7b8fb))
* **embeds:** 🐛 fix embed overlays, gone posts and media boxes ([72de0a8](https://github.com/115jon/ralph-meet/commit/72de0a8899b380413eeac0d2e238bc1ced413a48))
* **embeds:** 🐛 match spotify to the theme and fix embed link contrast ([0dc8cc8](https://github.com/115jon/ralph-meet/commit/0dc8cc87f476f6e131cd0b1cb59cca3f0351741a))
* **embeds:** 🐛 measure unsized videos before placing the play button ([0b5c576](https://github.com/115jon/ralph-meet/commit/0b5c576493401c223ae5a81b8fa14ce09dcc858b))
* **embeds:** 🐛 read tiktok player durations as seconds ([1a1dac8](https://github.com/115jon/ralph-meet/commit/1a1dac8aa2392258db1a538d91f9b39d341dfb74))
* **embeds:** 🐛 store partial embeds and retry failed links ([4db6918](https://github.com/115jon/ralph-meet/commit/4db69180660a65e0d42e56e9b42ab280304a58c0))
* **listen:** 🐛 move audio options onto the popover and stop 360 clipping ([2ed9e60](https://github.com/115jon/ralph-meet/commit/2ed9e601ec3cbb429613b3b26d05b87c2cf496a1))
* **listen:** 🐛 show readable copy for listen together errors ([7dadf31](https://github.com/115jon/ralph-meet/commit/7dadf3137eb97d209cca450cff7037a7dfbd96a9))
* **presence:** 🐛 cut status dot holes with a mask and ring the surface ([c73b561](https://github.com/115jon/ralph-meet/commit/c73b56166329c28ca220483563ab9fdd23d055df))
* **presence:** 🐛 use status tokens for dots and mute platform icons ([589f4a3](https://github.com/115jon/ralph-meet/commit/589f4a3d981f7877b8cdacc2c590a6e31449cef6))
* **profile:** 🐛 draw frame, effect and decoration on the profile modal ([a4ec4dc](https://github.com/115jon/ralph-meet/commit/a4ec4dcc23628f469b0555b29be7f5c7d20fdcb6))
* **profile:** 🐛 keep frame art inside the profile box and layered right ([220d13b](https://github.com/115jon/ralph-meet/commit/220d13b42bedcbab0dfd5055264f88933d1d7ec4))
* **profile:** 🐛 lay the modal avatar fallback on an accent tint ([73dbefc](https://github.com/115jon/ralph-meet/commit/73dbefcf2e0cdb6cb08d9467276d8c13d0fdae83))
* **profile:** 🐛 let profile theme colours stay on auto ([b0f1ed5](https://github.com/115jon/ralph-meet/commit/b0f1ed585267ea7aa45ce6081bfeda05398a182e))
* **profile:** 🐛 offer call to friends, not blocked users, on phones ([924489d](https://github.com/115jon/ralph-meet/commit/924489d35900e4cc7e1f7323aabe731d10e58ca8))
* **profile:** 🐛 wire popover message and drop dead controls ([373cf74](https://github.com/115jon/ralph-meet/commit/373cf746cfdb0cdee8fb487211c78bb10d7279e1))
* **realtime:** 🐛 raise the heartbeat timeout to 90s ([12530b0](https://github.com/115jon/ralph-meet/commit/12530b08f9bcee761585f235e68dd61c19b8eef3))
* **settings:** 🐛 keep the restart confirm open when it fails ([e005f40](https://github.com/115jon/ralph-meet/commit/e005f40935c7d6ba9de64e2ece3e3710729495e1))
* **settings:** 🐛 land workbench focus on the nav, not the first row ([3581b7b](https://github.com/115jon/ralph-meet/commit/3581b7bc46f3df673129e8cf12eddb3e54c38e2a))
* **settings:** 🐛 put the display name style dialog on the stacked layer ([b4ab16e](https://github.com/115jon/ralph-meet/commit/b4ab16edaa37f624fa61a39685feae9841bd4e29))
* **settings:** 🐛 stop sessions claiming no devices after a failed load ([a917581](https://github.com/115jon/ralph-meet/commit/a917581213c520cfa403d58daf9007824a06cee8))
* **settings:** 🐛 use tabs for shared links and hide raw errors ([2f9ad8f](https://github.com/115jon/ralph-meet/commit/2f9ad8fcb9ef1707275f96ddb853f3e1bb22c1f8))
* **ui:** 🐛 fix light-theme sliders, stage header and avatar fills ([67becb6](https://github.com/115jon/ralph-meet/commit/67becb62bae8fe9fc6178e6d6f7893ae1c8a5773))
* **ui:** 🐛 give disabled solid buttons a tonal state ([939c6d7](https://github.com/115jon/ralph-meet/commit/939c6d7ffaa72be98043a4b7bac35e7cbf4b4c38))
* **ui:** 🐛 give small controls 44px touch targets and press ([fabc933](https://github.com/115jon/ralph-meet/commit/fabc9333d913e57a0b790dcb646af5a38a80b0cb))
* **ui:** 🐛 keep the dialog close button absolutely positioned ([ead4263](https://github.com/115jon/ralph-meet/commit/ead4263b38941019f2f89c506f0f2bf614f8c280))
* **ui:** 🐛 let base ui pick where popover focus lands ([a861e40](https://github.com/115jon/ralph-meet/commit/a861e400826718a309d518edd3a7fea0c2fe8fa8))
* **ui:** 🐛 use accent ink for message links and inline code ([152a906](https://github.com/115jon/ralph-meet/commit/152a906d5ec52e44d44dba4ea9e63d51b5adba2d))
* **voice:** 🐛 drop stream menu items that do nothing ([e049abb](https://github.com/115jon/ralph-meet/commit/e049abb615b383ac82dcd7c3cafe45968e0dcbb5))
* **voice:** 🐛 fade reactions in place under reduced motion ([ae0fa63](https://github.com/115jon/ralph-meet/commit/ae0fa630cf70694c0c7eeb4125a19c33176339ac))
* **voice:** 🐛 fit floating players to phones and let them move ([6953707](https://github.com/115jon/ralph-meet/commit/69537076aadeecf8340fcf08d727f636dbdd0fbd))
* **voice:** 🐛 fit the screen share pickers to phones ([144d1d4](https://github.com/115jon/ralph-meet/commit/144d1d4712de19d4a44b86ac67e31dd7bd597865))
* **voice:** 🐛 pad full-screen call and debug overlays for the notch ([2d68980](https://github.com/115jon/ralph-meet/commit/2d6898012d2e594ae27d2c8915b59e671452b193))
* **voice:** 🐛 read the connection label from the state, not joined ([4bc551d](https://github.com/115jon/ralph-meet/commit/4bc551d91d8525a264a5f0a4f1da595a35edca7e))
* **voice:** 🐛 show call controls on touch and guard fullscreen ([dda7722](https://github.com/115jon/ralph-meet/commit/dda7722c831e7e1b3d24590f66161a8b432cec44))

## [3.2.0](https://github.com/115jon/ralph-meet/compare/v3.1.1...v3.2.0) (2026-10-22)


### Features

* **ui:** ✨ add design tokens, type scale and a visible focus ring ([72ba7b9](https://github.com/115jon/ralph-meet/commit/72ba7b9c19400e0093709e046e00422432039ae9))
* **ui:** ✨ share one dithered loading screen and empty states ([c34691c](https://github.com/115jon/ralph-meet/commit/c34691c3db651991c98880328a66c2fc144d7b34))

## [3.1.1](https://github.com/115jon/ralph-meet/compare/v3.1.0...v3.1.1) (2026-10-22)


### Bug Fixes

* **auth:** 🐛 keep desktop sessions across publishable key changes ([d737745](https://github.com/115jon/ralph-meet/commit/d737745a822bb86c9497a40bb5c1975bf3c62a03))
* **auth:** 🐛 release the code and return to /activate on not you ([823554c](https://github.com/115jon/ralph-meet/commit/823554c3abfaf44fd69e0956021384b884b207b7))
* **security:** 🐛 only follow same-origin redirects after sign-in ([c32da65](https://github.com/115jon/ralph-meet/commit/c32da65f98af5c941fa63011dfd36d1a4a6f7cbc))

## [3.1.0](https://github.com/115jon/ralph-meet/compare/v3.0.0...v3.1.0) (2026-10-22)


### Features

* **auth:** ✨ approve desktop sign-ins at /activate on dithered pages ([8a5e337](https://github.com/115jon/ralph-meet/commit/8a5e337a05a22aa6ad7974f715f0a8fecc0f3347))
* **auth:** approve desktop sign-ins at /activate on dithered pages ([1572756](https://github.com/115jon/ralph-meet/commit/1572756defb1f48b8f88419f9e615139d58e3985))

## [3.0.0](https://github.com/115jon/ralph-meet/compare/v2.0.2...v3.0.0) (2026-10-22)


### ⚠ BREAKING CHANGES

* **voice:** Browser media no longer supports the legacy raw-SFU signaling interfaces; consumers must publish and pull through PartyTracks. Native screen sharing retains its dedicated Calls signaling seam.
* **landing:** Completely new landing page design removes all previous custom UI showcase components (AnimatedChatShowcase, AnimatedVoiceShowcase, HeroInteractiveWorkspace, NetworkVisual)

### Features

* **auth:** ✨ sign in on desktop and mobile with a device code ([edaf484](https://github.com/115jon/ralph-meet/commit/edaf484e05b8b4337e8c60453f43124ed5b2df8e))
* **auth:** sign in on desktop and mobile with a device code ([6a390f6](https://github.com/115jon/ralph-meet/commit/6a390f67a8a021db288e0a57fc3b9d7bd1b96f92))
* **landing:** ✨ add framer-motion animations and bento layout ([cb65c9f](https://github.com/115jon/ralph-meet/commit/cb65c9f69802d9f2f3df79f585010d0743db672c))
* **landing:** ✨ polish homepage motion, a11y, and release fetch ([01eeec2](https://github.com/115jon/ralph-meet/commit/01eeec25cd26be90c11d472a21c3f111d3768a84))


### Bug Fixes

* **audio:** 🐛 align VAD gating with processed audio ([a775ef8](https://github.com/115jon/ralph-meet/commit/a775ef8afdae18ff8db02819796b2fed3d88a4d3))
* **audio:** 🐛 bypass sensitivity gating in Studio mode ([a551731](https://github.com/115jon/ralph-meet/commit/a551731f80f0ada20d0ce3d09d961b74e6bff14a))
* **audio:** 🐛 prevent silence ticks and preserve RNNoise compatibility ([5ab0fd6](https://github.com/115jon/ralph-meet/commit/5ab0fd6460b9a696edace772dcdaa2604bbaadd1))
* **auth:** 🐛 bounce native handoff and actually sign out web ([ef20ede](https://github.com/115jon/ralph-meet/commit/ef20ede4668f7f9a902fd202a77d87fe04945b59))
* **auth:** 🐛 wait for bearer token before web chat bootstrap ([7c9b65d](https://github.com/115jon/ralph-meet/commit/7c9b65d030e6b8bb81f48e1d75bebfcb445000ea))
* **chat:** 🎨 align voice dashboard and user panel styling ([a01294e](https://github.com/115jon/ralph-meet/commit/a01294e94829154d122dd635db82e847d4d10e9e))
* **chat:** 🐛 preserve GIF attachments on message send ([73fd29d](https://github.com/115jon/ralph-meet/commit/73fd29d14d3f4a3e8bbf2feb96058e800d6f1a0d))
* **chat:** 🐛 show voice mute and deafen states ([4f7aee6](https://github.com/115jon/ralph-meet/commit/4f7aee6b586ec1033f27913a696a17008fa40af6))
* **desktop:** 🐛 pin CEF hit-test correction ([efa0ded](https://github.com/115jon/ralph-meet/commit/efa0ded98cdfd0a2ce21e29ba1f9da8c6fba1a0b))
* **dialog:** 🐛 restore interactive portal layers ([8958488](https://github.com/115jon/ralph-meet/commit/8958488143915c92b8c3cdfd9ff0f33ddcb79cea))
* **embeds:** 🐛 tombstone deleted posts and refresh instagram media ([c2b53e9](https://github.com/115jon/ralph-meet/commit/c2b53e90fb0ffc30926facd4fa5f658681d4467c))
* **gif-picker:** 🐛 keep category search from opening suggestions ([865e8e5](https://github.com/115jon/ralph-meet/commit/865e8e5b64b6c1799716bd4152c87074f86d102e))
* **rate-limit:** 🐛 give proxy media its own request ceiling ([d1764d9](https://github.com/115jon/ralph-meet/commit/d1764d927a7c17f011823c32e0021f1ef77511f8))
* **security:** 🔒 harden document response headers ([378d856](https://github.com/115jon/ralph-meet/commit/378d856652f73b63102b020e4ff2bc003c079f15))
* **ssr:** 🐛 stabilize browser-only reads during SSR ([8d9b5f2](https://github.com/115jon/ralph-meet/commit/8d9b5f2218d72afae89a804e651c643969e7e9c8))
* **ui:** 🐛 keep modal selects from closing their dialogs ([b81e38d](https://github.com/115jon/ralph-meet/commit/b81e38d856df2e1a32b8533d84ebbebcd9ab16e6))
* **ui:** 🐛 normalize overlay z-index utilities ([262ec45](https://github.com/115jon/ralph-meet/commit/262ec45e9c902ff72b1e1ada4ad2a2f81af4c623))
* **ui:** 🐛 render emoji tokens in dynamic names ([48dbf80](https://github.com/115jon/ralph-meet/commit/48dbf804df94a6ab2bc61c48ca59f421f178bc09))
* **ui:** 🐛 render home icon from static assets ([b871ebc](https://github.com/115jon/ralph-meet/commit/b871ebc1c4d0ba9102e72ff1b1947db51cda40fa))
* **ui:** 🐛 type the select dismiss guard without a self reference ([3dc26a1](https://github.com/115jon/ralph-meet/commit/3dc26a19939126a2dc5b68f2d931b95c0b4c252d))
* **ui:** 💄 remove app-wide blur effects ([c63c4e2](https://github.com/115jon/ralph-meet/commit/c63c4e22f1dc7160542a901015fd3cf2e856215a))
* **validation:** 🔒 disable Zod JIT under CSP ([18b33f7](https://github.com/115jon/ralph-meet/commit/18b33f71f1a656ed1fb0ec6fabed4be8de831d05))
* **voice:** 🐛 keep speaking indicator after leave/rejoin ([4360e15](https://github.com/115jon/ralph-meet/commit/4360e15f2f1fe20870b645829c912605366e8ee1))
* **voice:** 🐛 preserve local speaking state on voice-ready ([02a6629](https://github.com/115jon/ralph-meet/commit/02a662997aff4ab8d2f32a29cb5b29b4c7c5608b))
* **voice:** 🐛 propagate profile updates across voice sessions ([f3ce7b0](https://github.com/115jon/ralph-meet/commit/f3ce7b0bda78ef32d11552f044c706c3b9de1c94))
* **voice:** 🐛 recover SFU media after signaling loss ([0053c3e](https://github.com/115jon/ralph-meet/commit/0053c3ed52c67ef7634838013c4f7ca5f0d4a2ae))
* **voice:** 🐛 reduce join latency and harden media lifecycle ([e9b3605](https://github.com/115jon/ralph-meet/commit/e9b36055d0bda69b7cfaa1378b00261dfb84e7aa))
* **voice:** 🐛 refresh SFU credentials and remote pulls ([9f789b0](https://github.com/115jon/ralph-meet/commit/9f789b0a362d9e5685283c7dc246a13c0e85a0e7))
* **voice:** 🐛 restore PartyTracks after reconnect ([54cffc8](https://github.com/115jon/ralph-meet/commit/54cffc89cee9507e9f1ee6b074bc85907419643f))
* **voice:** 🐛 wire microphone monitoring and speaking state ([e474868](https://github.com/115jon/ralph-meet/commit/e474868bf7fa3b38ab5542cb7d1f7f01d5681678))
* **voice:** 🐛 wire screen preview hide into DM calls ([530a3c1](https://github.com/115jon/ralph-meet/commit/530a3c13c95d93c56d106c77c15caee1476fbf73))


### Performance Improvements

* **chat:** ⚡️ stop message list scroll jumps ([14171b1](https://github.com/115jon/ralph-meet/commit/14171b1a36202f784bd28c3f8fcb1c07a90bde19))
* **voice:** ⚡️ prewarm PartyTracks from room ticket ([6117f36](https://github.com/115jon/ralph-meet/commit/6117f362587c8d84a84ea88d1b77b075f3f4a6fb))


### Code Refactoring

* **landing:** ♻️ redesign homepage with real screenshots and clean SaaS aesthetic ([1517cca](https://github.com/115jon/ralph-meet/commit/1517cca8b0f5de4925d55fc03542fcfb5ee2c9d5))
* **voice:** ♻️ move browser media to PartyTracks ([65748f2](https://github.com/115jon/ralph-meet/commit/65748f2839c0d97e7983676bb3edc89e9ecc6979))

## [2.0.2](https://github.com/115jon/ralph-meet/compare/v2.0.1...v2.0.2) (2026-07-25)


### Bug Fixes

* **voice:** 🐛 cancel delayed leave callbacks on unmount ([e1c5e9e](https://github.com/115jon/ralph-meet/commit/e1c5e9efa2bf2ff81329aa339704e6eb99f4aad0))
* **voice:** cancel delayed leave callbacks on unmount ([975fb49](https://github.com/115jon/ralph-meet/commit/975fb4943d184e0859e2bfc46d91f56cab25b44a))

## [2.0.1](https://github.com/115jon/ralph-meet/compare/v2.0.0...v2.0.1) (2026-07-24)


### Bug Fixes

* **desktop:** 🐛 harden window lifecycle and updater handoff ([92e15a4](https://github.com/115jon/ralph-meet/commit/92e15a492e0381f9010bd2670314a7e393dbb4de))
* **desktop:** 🐛 prevent DPI titlebar clicks from closing ([47a7b37](https://github.com/115jon/ralph-meet/commit/47a7b37075951990cb1be0164e36787abc5bc1b3))
* **desktop:** prevent DPI titlebar clicks from closing ([7ff230a](https://github.com/115jon/ralph-meet/commit/7ff230adcd519905b8cc466ca7755bcb6f6889d3))

## [2.0.0](https://github.com/115jon/ralph-meet/compare/v1.20.0...v2.0.0) (2026-07-23)


### ⚠ BREAKING CHANGES

* **listen-together:** listen_together.pause, listen_together.seek, and listen_together.skip commands now require entryId matching the current queue entry.
* Native deep links carrying session_token are rejected; use the short-lived auth-code handoff instead.
* **voice:** rename the internal VoiceActivity store exports to generic Activity names.
* **platform:** Native deep links carrying session_token are rejected; use the short-lived auth-code handoff instead.

### Features

* ✨ merge accumulated mainline changes ([7881468](https://github.com/115jon/ralph-meet/commit/78814684f48ed3cc62b7f4c2f9938e384b4f55a1))
* **chat:** ✨ add media actions and accurate X GIF WebP handling ([64e4bd9](https://github.com/115jon/ralph-meet/commit/64e4bd93aec05f1ba20e4eb68c6b4af709e77895))
* **chat:** ✨ add reaction details and picker interactions ([9d3b6c1](https://github.com/115jon/ralph-meet/commit/9d3b6c1248808f1a38efe69cbf1a6f25a5bd5cbf))
* **chat:** ✨ animate user panel identity and profile trigger ([00131c3](https://github.com/115jon/ralph-meet/commit/00131c394a15259292911cf7fdd03a1959397bde))
* **desktop:** ✨ add native custom titlebar ([1377440](https://github.com/115jon/ralph-meet/commit/13774407ee8a61a753676aea3bddcd80fb8d6b77))
* **listen-together:** ✨ preview pasted media links ([b298495](https://github.com/115jon/ralph-meet/commit/b298495160ddde026f57773a84f9288265b389bd))
* **listen-together:** ✨ ship interactive listening workspace ([9f4bd5d](https://github.com/115jon/ralph-meet/commit/9f4bd5d5507fd881fa842c38faf3448a320d3f4f))
* **profile:** ✨ add avatar picker and upload history ([8018170](https://github.com/115jon/ralph-meet/commit/801817086c46fd41b3bc450e459b50186221872d))
* **profile:** ✨ unify collectible profile surfaces ([14ab3ea](https://github.com/115jon/ralph-meet/commit/14ab3eafa14ce448bbb36bc8282ac47543e278b9))
* **realtime:** ✨ defer message postprocessing through queues ([fb1f712](https://github.com/115jon/ralph-meet/commit/fb1f712d7a3ec2811a8bc23b5eaa85576bc98f5e))
* **realtime:** ✨ optimize gateway payloads and DM soundboards ([fad3e58](https://github.com/115jon/ralph-meet/commit/fad3e58dd80dbb60581391778040776edcb81ae0))
* **realtime:** 🏗️ add durable background state processing ([5782990](https://github.com/115jon/ralph-meet/commit/57829908aa5f5afc572538814e0bd181ad23b2e3))
* **safe-fetch:** ✨ add streaming-aware safeFetch helper with capped readers ([72ea937](https://github.com/115jon/ralph-meet/commit/72ea937af16b577c0a94cc9e20299c10567ebc18))
* **soundboard:** ✨ add scoped playback manager and VAD activity ([e28c344](https://github.com/115jon/ralph-meet/commit/e28c344e3ce0595a79355a739902b17df7633c9c))
* **voice:** ✨ add per-server soundboard triggers ([38c154a](https://github.com/115jon/ralph-meet/commit/38c154a448eda4f02b447b8e427284390e198c1d))
* **voice:** ✨ move listen-together playback to floating UI ([#51](https://github.com/115jon/ralph-meet/issues/51)) ([c5ea7e4](https://github.com/115jon/ralph-meet/commit/c5ea7e4fe4c1624c7bcaea9f3017a44558288c21))
* **voice:** ✨ unify room media playback ([5e2e033](https://github.com/115jon/ralph-meet/commit/5e2e0338dd08ce5380f3d8e57dbf20cef1ef14ed))
* **wordle:** ✨ add onboarding and invalid guess feedback ([ce19d84](https://github.com/115jon/ralph-meet/commit/ce19d842c1e2cce637dc7dbb8da0cd867f950b84))


### Bug Fixes

* **api:** 🔒 add permissive zod validation for request bodies ([4a37cf9](https://github.com/115jon/ralph-meet/commit/4a37cf95012c82d7fef86e0a876058dc5372bf77))
* **api:** 🔒 validate channel request bodies ([755f366](https://github.com/115jon/ralph-meet/commit/755f366ef9801393b2f4aad202a2886f5349b872))
* **api:** 🔒 validate media request bodies ([666d2d7](https://github.com/115jon/ralph-meet/commit/666d2d723dd971f5cb597e2bc95c1c9d56754f6b))
* **api:** 🔒 validate server request bodies ([e631f40](https://github.com/115jon/ralph-meet/commit/e631f406cc97ed48daf8e0a2b454aca6dc2f8b64))
* **api:** 🔒 validate social request bodies ([65975ba](https://github.com/115jon/ralph-meet/commit/65975bafc20fe713c83da19a2985251a634087e3))
* **chat:** 🐛 improve mobile navigation layout ([b0ea0d6](https://github.com/115jon/ralph-meet/commit/b0ea0d6204a6caa703264e9e43d627bf694b3a47))
* **chat:** 🐛 keep sidebar channels clear of user panel ([d3934b3](https://github.com/115jon/ralph-meet/commit/d3934b3b9776469e35414f921e45be6dc2cb625b))
* **chat:** 🐛 normalize server flags for name edits ([#49](https://github.com/115jon/ralph-meet/issues/49)) ([f7dbb36](https://github.com/115jon/ralph-meet/commit/f7dbb36797eaf8dd4788a48c3843dfca7231bee2))
* **chat:** 🐛 preserve channel URLs without remounting chat ([c3547d3](https://github.com/115jon/ralph-meet/commit/c3547d3fc9ca5464da015783dfa25444699f2420))
* **chat:** 🐛 prevent home icon mask collisions ([8730bdc](https://github.com/115jon/ralph-meet/commit/8730bdc2550b8918f722b390d490ad6aa04a8b22))
* **chat:** 🐛 restore route-aware title bars ([8a1c98b](https://github.com/115jon/ralph-meet/commit/8a1c98b1e0fa640cba95c6ee5e0a46d08b55133d))
* **chat:** 🐛 stabilize chat state synchronization ([aa415dc](https://github.com/115jon/ralph-meet/commit/aa415dc4959f1a825f735453ad846949f6552a53))
* **chat:** 🐛 stabilize profile editor and soundboard drag ([0984579](https://github.com/115jon/ralph-meet/commit/098457986f7368e57923c9abe3af4a5ae40b68e1))
* **chat:** 🐛 stop notification updates from reloading history ([a15420c](https://github.com/115jon/ralph-meet/commit/a15420c4162ed9431c22d1c57a278c4923dbd90e))
* **chat:** 🐛 swap quick reply for edit on own messages ([433df84](https://github.com/115jon/ralph-meet/commit/433df848fe2c5e9105999ebac7cd71ddd27c51bf))
* **chat:** 🐛 unify theme-aware status indicators ([79c366e](https://github.com/115jon/ralph-meet/commit/79c366ef2f63110f879dfa1eb8de911d9ef19a73))
* **ci:** 🐛 configure Worker capability secret ([73d375a](https://github.com/115jon/ralph-meet/commit/73d375a71c888838b024e8157bc52da81b91b57a))
* **ci:** 🐛 ignore generated changelog formatting ([267c40d](https://github.com/115jon/ralph-meet/commit/267c40d8b0e6e0b4829ac0d3d1cf06ba57207ac3))
* **ci:** 🐛 ignore generated changelog formatting ([448a15d](https://github.com/115jon/ralph-meet/commit/448a15d0e16257939238879f8781ba73ba740cb0))
* **ci:** 🐛 serialize Worker runtime tests ([6cda657](https://github.com/115jon/ralph-meet/commit/6cda657bb351acc08d2a794284520f3a5922a0de))
* **desktop:** 🐛 harden native titlebar lifecycle ([b9f15b3](https://github.com/115jon/ralph-meet/commit/b9f15b322f014760accc7e1d8c8faf6180353e96))
* **dev:** 🐛 type optional Vite dependency exclusions ([f3f46bc](https://github.com/115jon/ralph-meet/commit/f3f46bcbb79126afe8f1a9a7c8dc311e4ec7d60e))
* **embeds:** 🔒 route external fetchers through safeFetch with capped reads ([55a8a1b](https://github.com/115jon/ralph-meet/commit/55a8a1b33d67707911dfea874af664a196c1e8b1))
* **listen-together:** 🐛 avoid playback resync when opening queue ([170a9b8](https://github.com/115jon/ralph-meet/commit/170a9b8cffa858fe9095d098cdaa3bbb674535e8))
* **listen-together:** 🐛 fix player layout and contrast ([0fc4564](https://github.com/115jon/ralph-meet/commit/0fc4564478647b109d71ac91a3b5f850a2d46e8b))
* **listen-together:** 🐛 harden playback synchronization ([cc6b548](https://github.com/115jon/ralph-meet/commit/cc6b548d752168172bb18e329f7e31efab4a3c87))
* **listen-together:** 🐛 keep playback synced across tracks ([d88cc45](https://github.com/115jon/ralph-meet/commit/d88cc4532e59f3df90d1e9bb72c3e002cb26ebf3))
* **listen-together:** 🐛 preserve cross-browser playback ([7122b23](https://github.com/115jon/ralph-meet/commit/7122b231c1051d284aa6e02c30390aa40c8145b6))
* **media:** 🐛 prevent passive microphone capture ([6cd2f40](https://github.com/115jon/ralph-meet/commit/6cd2f401efaf685f712570ebd01cd5b2c472c009))
* **media:** 🔒 tighten proxy host allowlist ([7c80c8a](https://github.com/115jon/ralph-meet/commit/7c80c8aa6d4f5934fd7a8533a86f08846c356608))
* **navigation:** 🐛 isolate back button history cleanup ([3fafc62](https://github.com/115jon/ralph-meet/commit/3fafc625f9a5f3dc6017c0d39f63829da1e38fc8))
* **platform:** 🔒 harden realtime access and package boundaries ([1fb6988](https://github.com/115jon/ralph-meet/commit/1fb6988be4fd2d5f3e56ec0f662c3d7f997e4165))
* **profile-frame:** 🐛 contain border layers within surfaces ([d2d81e3](https://github.com/115jon/ralph-meet/commit/d2d81e38eb674d3be96d943ebc705f4d72051a7a))
* **profile-frame:** 🐛 fit framed editor previews to frame bounds ([3c9d479](https://github.com/115jon/ralph-meet/commit/3c9d479f24238f85d1976cf18b5ca9ecde6d7cf4))
* **profile-mobile:** 🐛 contain themed drawer content within frame ([31b25a5](https://github.com/115jon/ralph-meet/commit/31b25a5bd229b4741a8d847ee10f081246191245))
* **profile:** 🐛 validate identity edits with shared Zod schemas ([a4cec09](https://github.com/115jon/ralph-meet/commit/a4cec09416410f8e92f9b5c266772684cfbb63cd))
* **rate-limiter:** 🔒 persist DO rate-limit buckets to SQLite storage ([58e1de4](https://github.com/115jon/ralph-meet/commit/58e1de43c77a02b941341e78330b72528ce8e828))
* **realtime:** 🐛 harden websocket resume continuity ([58afc2a](https://github.com/115jon/ralph-meet/commit/58afc2a3c187423ce2dd5c9b7583db2df83ebcaa))
* **realtime:** 🐛 resume chat gateway events safely ([3ab4f5b](https://github.com/115jon/ralph-meet/commit/3ab4f5bd2e8c66eddbcb2bcdd84c99a276c4504a))
* **routes:** 🐛 ignore soundboard upload test as route ([bf2be65](https://github.com/115jon/ralph-meet/commit/bf2be65b69d3900a0656dc6526538e8bd7acc9ed))
* **server:** 🔒 hide internal error details ([5b14a9d](https://github.com/115jon/ralph-meet/commit/5b14a9d84e8335131291ad5485a20b051c0e300d))
* **shop:** 🐛 use Yapper as the sole catalog source ([d7a3ff0](https://github.com/115jon/ralph-meet/commit/d7a3ff0e1ff7b2b14b9c40ab7dfdfa020ea8358f))
* **soundboard:** 🐛 broadcast and bound automatic playback ([36f47b6](https://github.com/115jon/ralph-meet/commit/36f47b6006157e89bc5bd04cdf46a2305db31d16))
* **tooling:** 🐛 complete lint baseline ([6c793d8](https://github.com/115jon/ralph-meet/commit/6c793d8bb10b59b5df5b7df8be5dad106dce7a6f))
* **types:** 🐛 restore Cloudflare payload type safety ([1e5adbe](https://github.com/115jon/ralph-meet/commit/1e5adbe0d26f4098ddaa92c27b19799e0da719c3))
* **ui:** 🐛 prevent modal focus from resetting scroll ([6979ead](https://github.com/115jon/ralph-meet/commit/6979ead30fabcaa6f5afe3b74c03eeecd64a41c0))
* **ui:** 🐛 prevent splash logo hydration mismatch ([d850b52](https://github.com/115jon/ralph-meet/commit/d850b527a809d4ef2e43b73c38b3370aaf320f1e))
* **ui:** 🐛 prevent splash logo theme flicker ([c8209ad](https://github.com/115jon/ralph-meet/commit/c8209ad78eae43794da1770962202cab2eeb4723))
* **voice:** 🐛 analyze the raw microphone for speaking state ([3aa49a6](https://github.com/115jon/ralph-meet/commit/3aa49a693e90625e9bf52edd1aecb322d09e9ad7))
* **voice:** 🐛 dispose SFU and audio lifecycle resources ([7f255f4](https://github.com/115jon/ralph-meet/commit/7f255f4045ca325bc77153309f0b35bbff416e5e))
* **voice:** 🐛 harden asynchronous media lifecycle ([1e8746e](https://github.com/115jon/ralph-meet/commit/1e8746e317c7f0199b88fa6817eef63348f4ec62))
* **voice:** 🐛 ignore expected listen-together play cancellation ([4694282](https://github.com/115jon/ralph-meet/commit/46942822111085703714e71e1f18411d60db3974))
* **voice:** 🐛 keep camera publishing live in background ([64cf6de](https://github.com/115jon/ralph-meet/commit/64cf6de94ec7316fc5ae84146ba761e3fffed270))
* **voice:** 🐛 log SFU teardown reasons ([1b7b6d8](https://github.com/115jon/ralph-meet/commit/1b7b6d8e5376e666fa14f24a30be0d686cb3a714))
* **voice:** 🐛 preserve call when navigating to text ([b0c46df](https://github.com/115jon/ralph-meet/commit/b0c46dfb5a8438b8db99b2c7732bdca238f6fd5d))
* **voice:** 🐛 restore Cloudflare pull negotiation ([7db6524](https://github.com/115jon/ralph-meet/commit/7db652433d52ed12ee323fcb688826fc17c59ea1))
* **voice:** 🐛 restore spatial audio join guard ([fe1e7e9](https://github.com/115jon/ralph-meet/commit/fe1e7e90731bf94f572a92feeeb887b4eeb43227))
* **voice:** 🐛 scope VAD to the outbound microphone ([64a5bb7](https://github.com/115jon/ralph-meet/commit/64a5bb7a01c97341bc7acc45739c7fbdff75e2d0))
* **voice:** 🐛 stabilize playback and focused stage ([376d060](https://github.com/115jon/ralph-meet/commit/376d060388f9e9612536dac249e428edfa3d3d3d))
* **wordle:** 🐛 enforce valid guesses and secure activity sync ([5956227](https://github.com/115jon/ralph-meet/commit/595622753d5a2e2fb797946a6382de776612a772))


### Performance Improvements

* **chat:** ⚡️ speed up channel history loading ([8c459e1](https://github.com/115jon/ralph-meet/commit/8c459e10f4ce61bc024a401e08e6a5063a432ac1))
* **listen-together:** ⚡️ batch Spotify playlist resolution ([dac8d66](https://github.com/115jon/ralph-meet/commit/dac8d66e73ceb743740c7202a7768d0cbc1eb24e))
* **meeting-room:** ⚡️ batch channel access checks ([a07b8a0](https://github.com/115jon/ralph-meet/commit/a07b8a016e7dc2c8267f7be881c055be8a0fa20e))
* **meeting-room:** ⚡️ batch server-membership check in broadcastToServerMembers ([2d83a6c](https://github.com/115jon/ralph-meet/commit/2d83a6cbceb0555e624e61a067c670e3c29284d8))
* **proxy-media:** ⚡️ stream synthetic range slices instead of buffering full body ([6fb7cd0](https://github.com/115jon/ralph-meet/commit/6fb7cd09fce7010cb16184c56f1ed798ef141411))
* **voice:** ⚡️ isolate listen-together playback renders ([7d7ab37](https://github.com/115jon/ralph-meet/commit/7d7ab37c043b9892c563f3b9f72ef1e0cf19857b))


### Code Refactoring

* ♻️ consolidate realtime under root Worker ([#54](https://github.com/115jon/ralph-meet/issues/54)) ([39ef729](https://github.com/115jon/ralph-meet/commit/39ef729ce40223a6bfc5f7e61bfb8f7cabf7ef9f))

## [1.20.0](https://github.com/115jon/ralph-meet/compare/v1.19.1...v1.20.0) (2026-07-10)

### Features

- **listen-together:** ✨ add local loudness control ([7c86974](https://github.com/115jon/ralph-meet/commit/7c86974973750ff9dedd3102ed4b55f6381ab28c))
- **voice:** 🔒 add realtime socket admission ([0b1b1b5](https://github.com/115jon/ralph-meet/commit/0b1b1b5fbedc3e04bcfe1fd3cb937b8a38a03c8d))
- **voice:** 🔒 add realtime socket admission ([12b4ab7](https://github.com/115jon/ralph-meet/commit/12b4ab7ad40cb71e12b57bca70ac37041e286fe1))

### Bug Fixes

- **desktop:** 🐛 default installed capture policy to wgc-enabled ([84c777f](https://github.com/115jon/ralph-meet/commit/84c777f5959e3cebcbacbaaaa44e149425399da9))
- **desktop:** 🐛 persist settings and relaunch safely ([4b42b6f](https://github.com/115jon/ralph-meet/commit/4b42b6f358915f0633ba195cbc42037a05a8bbb4))
- **listen-together:** 🐛 contain loudness switch thumb ([443a945](https://github.com/115jon/ralph-meet/commit/443a9452a914d66d0edd38a5c63a1f524dd7c26d))
- **listen-together:** 🐛 refresh stale playback urls and add logs ([e238d54](https://github.com/115jon/ralph-meet/commit/e238d543ec64af364e407e77090d053b50d4b377))
- **sync:** 🐛 propagate cross-session chat updates ([fec8f54](https://github.com/115jon/ralph-meet/commit/fec8f544a1d1a47a18b788f5b13e5e1a2faaaa23))
- **voice:** 🐛 restore admitted websocket upgrades ([bfe84f9](https://github.com/115jon/ralph-meet/commit/bfe84f95765a294dde9e067442ba952bbb8ed6db))
- **voice:** 🐛 start socket after ticket fetch ([41192a0](https://github.com/115jon/ralph-meet/commit/41192a074b992d5a8de6f6f0f29d68d979bbe5df))
- **voice:** 🐛 wire mini preview context menu actions ([16e89ff](https://github.com/115jon/ralph-meet/commit/16e89ffde0972777af37d6b0ff1e2e4d7740ba98))
- **voice:** 🔒 harden sfu lifecycle diagnostics ([91179df](https://github.com/115jon/ralph-meet/commit/91179df3bb3eca3ed1e2c99f80185d2303b4fb95))

### Performance Improvements

- **theme:** ⚡️ simplify theme rendering and bundle fonts ([0b7f612](https://github.com/115jon/ralph-meet/commit/0b7f612af4ee3d5727f2b224d9f9611db8fead5b))

## [1.19.1](https://github.com/115jon/ralph-meet/compare/v1.19.0...v1.19.1) (2026-07-09)

### Bug Fixes

- **chat:** 🐛 avoid nested buttons in gif media tiles ([e3658a1](https://github.com/115jon/ralph-meet/commit/e3658a1d5c81c8426310a89bb85a8d99184b0ad1))
- **profile:** 🐛 persist default profile theme colors ([c1491c1](https://github.com/115jon/ralph-meet/commit/c1491c158628af6672d51e7cfcd954e2e6df9c36))

## [1.19.0](https://github.com/115jon/ralph-meet/compare/v1.18.0...v1.19.0) (2026-07-09)

### Features

- **chat:** ✨ unify profile previews and add thumbnail call controls ([f02184b](https://github.com/115jon/ralph-meet/commit/f02184bee866226426d202e254ea0444fbce0e76))
- **voice:** ✨ add compact listen together player ([a694e04](https://github.com/115jon/ralph-meet/commit/a694e04e2f573c4d3faf49c120856374c443683e))

### Bug Fixes

- **profile:** 🐛 correct edit modal profile previews ([293ebac](https://github.com/115jon/ralph-meet/commit/293ebacce518163f81e6ef0fe9c6591e7bd79c6e))

## [1.18.0](https://github.com/115jon/ralph-meet/compare/v1.17.0...v1.18.0) (2026-07-08)

### Features

- **activities:** ✨ add warp rush 3d prototype ([b5af8e6](https://github.com/115jon/ralph-meet/commit/b5af8e6872fdaffd8952b2c9ad43fc6cdca313b2))

### Bug Fixes

- **chat:** 🐛 unify custom nameplate mask rendering ([1f1e2a5](https://github.com/115jon/ralph-meet/commit/1f1e2a5a121af414a846bccf8d5f4fd34c300dc5))
- **profile:** 🐛 align profile effect preview typings ([34f555a](https://github.com/115jon/ralph-meet/commit/34f555aba9266c5cc8433df00400a8d01f8d4b09))
- **profile:** 🐛 keep collectible edits local until save ([8c03e78](https://github.com/115jon/ralph-meet/commit/8c03e789a622e69437478a03c6918c4d4f7c5533))

## [1.17.0](https://github.com/115jon/ralph-meet/compare/v1.16.0...v1.17.0) (2026-07-08)

### Features

- **chat:** ✨ add resizable left sidebar ([7562ace](https://github.com/115jon/ralph-meet/commit/7562ace2ea2b6ff4680050dbee85020da0cfe0b4))
- **profile:** ✨ add live profile metadata and presence surfaces ([7c7c3a8](https://github.com/115jon/ralph-meet/commit/7c7c3a8ea97cdb169abb6aaf45f630e00c78e959))

### Bug Fixes

- **channels:** 🐛 preserve decorated names across chat ui ([80cf37b](https://github.com/115jon/ralph-meet/commit/80cf37b8b5c464f622f3644e5ce1809d3cf253f1))
- **chat:** 🐛 render TikTok embed emoji inline ([8a2d78c](https://github.com/115jon/ralph-meet/commit/8a2d78ccc0f27a83fa5c15d9239efdb14d3aa5ff))
- **profile:** 🐛 fix themed profile previews and status actions ([ca873ad](https://github.com/115jon/ralph-meet/commit/ca873adeba74fb33ec201426456a33570514e206))

## [1.16.0](https://github.com/115jon/ralph-meet/compare/v1.15.0...v1.16.0) (2026-07-07)

### Features

- **profile:** ✨ add profile themes and display name styling ([7256f48](https://github.com/115jon/ralph-meet/commit/7256f485ee89bbaa79eabe03879d4d31674f4177))

### Bug Fixes

- **chat:** 🐛 render styled display names in member lists ([f4bf588](https://github.com/115jon/ralph-meet/commit/f4bf588e0e16388c1f5acefa072e735d0006c275))
- **desktop:** 🐛 restore desktop command permissions ([3269c51](https://github.com/115jon/ralph-meet/commit/3269c512a89c39ee58c63dda6e2933e7816e57c5))
- **embeds:** 🐛 build instagram embeds without oembed ([a9badfb](https://github.com/115jon/ralph-meet/commit/a9badfb02abfeb732a64bf71c24c0918e2641445))
- **embeds:** 🐛 refresh stale Instagram and TikTok embeds ([896663b](https://github.com/115jon/ralph-meet/commit/896663b3ba9a97f0d581156e8890d236005f29b3))
- **embeds:** 🐛 refresh tiktok assets and share hydration ([0ad1565](https://github.com/115jon/ralph-meet/commit/0ad1565ec16c8baa4b8df6459ff708c09b7a43f4))
- **embeds:** 🐛 restore Instagram author metadata ([eecb625](https://github.com/115jon/ralph-meet/commit/eecb625ee3a4df778cadc26f31d0f867a6a8eb20))
- **embeds:** 🐛 use video attachments for instagram media ([fd9d654](https://github.com/115jon/ralph-meet/commit/fd9d654d918d98387af13d81b5d78e6ddc8a633f))
- **listen-together:** 🐛 harden remote youtube resolution ([2f6d3b5](https://github.com/115jon/ralph-meet/commit/2f6d3b5b8997e2191d9de65382c686a8bd8ecb1f))
- **listen-together:** 🐛 isolate youtube fallback clients ([b037f27](https://github.com/115jon/ralph-meet/commit/b037f2709268a2997f4102ba810f3acd3b5001b4))
- **voice:** 🐛 stabilize dashboard overlays and diagnostics ([ab9f394](https://github.com/115jon/ralph-meet/commit/ab9f394cb40e7d841e9e6e4518163e6d9893ab36))

## [1.15.0](https://github.com/115jon/ralph-meet/compare/v1.14.1...v1.15.0) (2026-07-07)

### Features

- **avatar:** ✨ add avatar framing and collectible displays ([bcff1a6](https://github.com/115jon/ralph-meet/commit/bcff1a69d7561712492f4f334e72ca4755173031))
- **chat:** ✨ add message delete modal ([3d9d370](https://github.com/115jon/ralph-meet/commit/3d9d3709d3a1e62559e88d635ba9d19d965a1f95))
- **client:** ✨ integrate react-scan and lazily load hydration ([4a8cda5](https://github.com/115jon/ralph-meet/commit/4a8cda594b12f6ffb6b6ddc1c715ed0de93921e7))
- **desktop:** ✨ add sign-in link fallback ([ebd7dcd](https://github.com/115jon/ralph-meet/commit/ebd7dcd8f2246d872497c02a930a4795080d977a))
- **desktop:** ✨ show startup handoff status ([bc4ca52](https://github.com/115jon/ralph-meet/commit/bc4ca524d0ca2a4f8587a363ef5bba1bf3169154))
- **embeds:** ✨ add x tweet text expansion controls ([21a48f9](https://github.com/115jon/ralph-meet/commit/21a48f9decfd59c5e369cef65f9ee3dd74ff93af))
- **embeds:** ✨ refine instagram embeds and viewer gestures ([d4ac1fd](https://github.com/115jon/ralph-meet/commit/d4ac1fddcb639e0b6296887a474db08617b9816e))
- **embeds:** ✨ refine x embed rendering ([89ef0f9](https://github.com/115jon/ralph-meet/commit/89ef0f970b8e31990fbd07b5a11d3c2b01cd9107))
- **listen-together:** ✨ add worker-native audio queue and resolver ([c86025d](https://github.com/115jon/ralph-meet/commit/c86025d1075afed06f0aef582ce2c69c561138c7))
- **media:** ✨ persist video playback preferences ([8602117](https://github.com/115jon/ralph-meet/commit/8602117e3124df4507d80b0a2632c4e28c9df189))
- **notifications:** ✨ show unread count in title ([1f31158](https://github.com/115jon/ralph-meet/commit/1f311585519c1131fe53198c752f0f35ebbad54d))
- **room:** ✨ add room link copy action ([0fcab17](https://github.com/115jon/ralph-meet/commit/0fcab178cd7d9b847656976c282d5887d4e5a519))
- **room:** ✨ clarify demo chat limits ([c23bf1d](https://github.com/115jon/ralph-meet/commit/c23bf1d3f923fb4b65e61904de5437e33472ff14))
- **room:** ✨ show screen share viewers ([43c141b](https://github.com/115jon/ralph-meet/commit/43c141be54eeec9fa69271acf2c41a272ecbbb63))
- **room:** ✨ warn when microphone is missing ([25815b6](https://github.com/115jon/ralph-meet/commit/25815b6d39d4c2b9b4a62818c0798dfe1304fe53))
- **settings:** ✨ improve profile customization controls ([dde0864](https://github.com/115jon/ralph-meet/commit/dde086466c266585807d7bd7f84de0cac1b4f8cf))
- **settings:** ✨ redesign profile settings experience ([2c0fcd6](https://github.com/115jon/ralph-meet/commit/2c0fcd6363e2009d9c3952889899ab1b48be1696))
- **shop:** ✨ add collectible detail modal ([2345327](https://github.com/115jon/ralph-meet/commit/234532718e8cf3f1ad5a4cf9742114f5b22a7e79))
- **shop:** ✨ cache collectibles and mirror yapper browsing ([bff6575](https://github.com/115jon/ralph-meet/commit/bff657548a82bbfc95a5676cfa690ddb8ed3ef19))
- **voice:** ✨ add rnnoise noise suppression controls ([ff14cc8](https://github.com/115jon/ralph-meet/commit/ff14cc8b0e8cc92b43fa1b366bf60c61b0ed1dd5))
- **voice:** ✨ copy diagnostics bundle ([c0768fe](https://github.com/115jon/ralph-meet/commit/c0768fec7211b7872a92889cb07c34627adfa8bc))
- **voice:** ✨ remember screen share defaults ([0e743c4](https://github.com/115jon/ralph-meet/commit/0e743c44e2d26aacb17e609cc62249e4abf1207b))
- **voice:** ✨ show room connection status ([0579fe4](https://github.com/115jon/ralph-meet/commit/0579fe40fddd36fa06c3d9842dcf8fd81e64b9da))
- **web:** ✨ use green favicon in development ([57e3321](https://github.com/115jon/ralph-meet/commit/57e3321edb22c9718e269a34572f0ef3440c78ff))
- **worker:** ✨ add health check endpoint ([9e60e18](https://github.com/115jon/ralph-meet/commit/9e60e18e095ebb314dd63bfa3849a5c4300f5638))

### Bug Fixes

- **a11y:** 🐛 add explicit button types ([f577012](https://github.com/115jon/ralph-meet/commit/f5770126840e418234afca583de52823e02caff3))
- **chat:** 🐛 avoid hard reloads after auth callback ([45abe7f](https://github.com/115jon/ralph-meet/commit/45abe7f53c65fd48c004c1f95fca451157222c8a))
- **chat:** 🐛 avoid nested buttons in dm list ([88bff0c](https://github.com/115jon/ralph-meet/commit/88bff0c5376a3e5aa2c9e54cf25b97cb173cfbab))
- **chat:** 🐛 collapse duplicate channels after create ([6bf6960](https://github.com/115jon/ralph-meet/commit/6bf6960312595b65b21eea68881a0b267f08c22b))
- **chat:** 🐛 defer proxied x video loads ([cf82c9e](https://github.com/115jon/ralph-meet/commit/cf82c9e4eda6cd4bf7ddf58fb58027e59fcc86aa))
- **chat:** 🐛 hydrate tiktok embeds into the custom player ([a67f777](https://github.com/115jon/ralph-meet/commit/a67f777d47a9766508754c696c163024c79f56b9))
- **chat:** 🐛 polish tiktok slideshow embeds ([ffed626](https://github.com/115jon/ralph-meet/commit/ffed626906ee2f12f5c072ef90d2f0fde1120c45))
- **chat:** 🐛 show initial loading tips ([855739b](https://github.com/115jon/ralph-meet/commit/855739b225946eb924e41f7ade25d4a77c9647b0))
- **chat:** 🐛 show live media on gif shortcut cards ([4778503](https://github.com/115jon/ralph-meet/commit/477850384ec553327e902704c5a2de9baec8e969))
- **collectibles-ui:** 🐛 align profile effects and responsive shop flows ([02d7ecb](https://github.com/115jon/ralph-meet/commit/02d7ecbbfbd6d301da231241a0fcc6c5de2fd6ec))
- **embeds:** 🐛 restore x emoji fallbacks and dom coverage ([dbbb2a7](https://github.com/115jon/ralph-meet/commit/dbbb2a71f39f0063ed8fb194299a0d5807ad8c92))
- **embeds:** 🐛 restore x tweet inline links ([b163d3f](https://github.com/115jon/ralph-meet/commit/b163d3f2a128a15aa19e7ed57cd4bbc7d88ec822))
- **embeds:** 🐛 stabilize tiktok media hydration and proxy refresh ([5d5b0c5](https://github.com/115jon/ralph-meet/commit/5d5b0c50f1320743400456f9cd671f21cd5f3d03))
- **embeds:** 🐛 support tiktok live-photo slides ([5925a82](https://github.com/115jon/ralph-meet/commit/5925a821e807a6555fab07fceadc8048965b7bd4))
- **embeds:** 🐛 support tiktok slideshow embeds ([db972d6](https://github.com/115jon/ralph-meet/commit/db972d6afab1924c12ad938238f3f9ef8ce972ae))
- **media:** 🐛 keep volume slider open during handoff ([624e67a](https://github.com/115jon/ralph-meet/commit/624e67a67c1e09f614f83f8bbc72df5958d2a998))
- **profile:** 🐛 restore collectible effect layering and playback ([5627093](https://github.com/115jon/ralph-meet/commit/56270930a6dfe68e4be62bc8e508b658a51bcdec))
- **proxy-media:** 🐛 redirect tiktok media on proxy failures ([99ae9d0](https://github.com/115jon/ralph-meet/commit/99ae9d013aa8a7fc2022a04984aa09ed667223f4))
- **proxy-media:** 🐛 refresh signed tiktok media urls ([f298be2](https://github.com/115jon/ralph-meet/commit/f298be27e9973a38f1af964786678be2a5dbda1f))
- **recovery:** 🐛 restore non-rtc chat and shop salvage ([5e783e3](https://github.com/115jon/ralph-meet/commit/5e783e3b783f76f1fcb9f47ccefdfe9632eefb26))
- **room:** 🐛 stop resuming expired or intentional leaves ([5dd08a9](https://github.com/115jon/ralph-meet/commit/5dd08a92c6f0344f57fc99e3f745136a16c0ed3a))
- **shop:** 🐛 replace sidebar nav with responsive filters ([29a2fef](https://github.com/115jon/ralph-meet/commit/29a2fef796bc963b577b52ec6872d6515c2cb73a))
- **tiktok:** 🐛 recover slideshow embeds from stale cache misses ([1c8b3b2](https://github.com/115jon/ralph-meet/commit/1c8b3b24fd4c38215b366818a52299ab3f005816))
- **tiktok:** 🐛 smooth video poster hydration updates ([c16a757](https://github.com/115jon/ralph-meet/commit/c16a75722b047689fced9ec2733a85d76900f27b))
- **ui:** 🐛 retain delayed-unmount payloads during close ([eb043f4](https://github.com/115jon/ralph-meet/commit/eb043f4cb080d97ee738a87fd9134e62110e2438))
- **voice:** 🐛 clear voice presence on tab close ([eeb7254](https://github.com/115jon/ralph-meet/commit/eeb72540d1a6a8dd0ef502d06866c5f2500ad46c))
- **voice:** 🐛 hide pending tracks from voice ready ([4b3662a](https://github.com/115jon/ralph-meet/commit/4b3662aab08287673d685ecb9067362dc41e7611))
- **voice:** 🐛 ignore stale voice socket disconnects ([dadaea9](https://github.com/115jon/ralph-meet/commit/dadaea9c681eecfe373095600c81962ac8449975))
- **voice:** 🐛 plumb room session ids through voice tools ([33a87f5](https://github.com/115jon/ralph-meet/commit/33a87f50587b226668fa109dbf02dc8aa1fef5dc))
- **voice:** 🐛 preserve preview behavior across resume paths ([34749d7](https://github.com/115jon/ralph-meet/commit/34749d700a9eaca4e5d9c9a360615d3096e21a0e))
- **voice:** 🐛 preserve screen share tracks during push recovery ([3f9dad6](https://github.com/115jon/ralph-meet/commit/3f9dad6129b9b52ab0f1e4c8707f49ba17c3279a))
- **voice:** 🐛 reject expired pending reconnect transfer ([c03a2ed](https://github.com/115jon/ralph-meet/commit/c03a2ed4f7078e6b923df8886ac570b7cf76a0e1))
- **voice:** 🐛 remove stopped remote tracks from state ([7edb233](https://github.com/115jon/ralph-meet/commit/7edb233b418964c3e211f737a2e4ee56e71fbf3b))
- **voice:** 🐛 render voice details in a portal ([0c707b4](https://github.com/115jon/ralph-meet/commit/0c707b43dbcd8d5c77adb8c3520cd94cdde78cb9))
- **voice:** 🐛 restore raw avatar on focused stage ([8f41283](https://github.com/115jon/ralph-meet/commit/8f41283682384e1beef8c526adb68b4a18103307))

### Performance Improvements

- **chat:** ⚡️ memoize video attachment surface ([dae48e5](https://github.com/115jon/ralph-meet/commit/dae48e5dc1a26ba2c426a5f5c276a6ec52ed3a32))

## [1.14.1](https://github.com/115jon/ralph-meet/compare/v1.14.0...v1.14.1) (2026-06-30)

### Bug Fixes

- **ui:** 🐛 restore centered dialog layouts ([8f45590](https://github.com/115jon/ralph-meet/commit/8f45590dbdbbc199bc9e8973b1530ce1f226f440))

## [1.14.0](https://github.com/115jon/ralph-meet/compare/v1.13.0...v1.14.0) (2026-06-30)

### Features

- **desktop:** ✨ harden installer updates and hook unloading ([d13d8d9](https://github.com/115jon/ralph-meet/commit/d13d8d95d00ab8e1db071154d5e78b088f80dfcd))
- **desktop:** ✨ ship versioned installs and hook shutdown hardening ([35c1026](https://github.com/115jon/ralph-meet/commit/35c10269c95f6d6760a1faac9398973d3ea7de7a))
- **voice:** ✨ add floating stream mini previews ([ef61dee](https://github.com/115jon/ralph-meet/commit/ef61dee2b70ebf9e72ef99d695531108bd455191))

### Bug Fixes

- **a11y:** 🐛 improve media accessibility semantics ([6c52e24](https://github.com/115jon/ralph-meet/commit/6c52e2418102da79c975bbac5fc0e2df140cb787))
- **a11y:** 🐛 reduce react doctor accessibility warnings ([38d26fe](https://github.com/115jon/ralph-meet/commit/38d26fef883232bbe6c1608046de0c08663876ae))
- **a11y:** 🐛 use native controls for media previews ([0f6bab7](https://github.com/115jon/ralph-meet/commit/0f6bab71d66e35944ab4853be0fe4cd95b0c26f8))
- **a11y:** 🐛 use native dialog and button semantics ([fe61028](https://github.com/115jon/ralph-meet/commit/fe61028cfa65e4b1d289220fc506e8c69815059e))
- **build:** 🐛 set ci mode for installer script ([f292f56](https://github.com/115jon/ralph-meet/commit/f292f5637c12a823c50e0742b6ff4538c53f6432))
- **screen-share:** 🐛 restore self-capture sources and icons ([2e815a2](https://github.com/115jon/ralph-meet/commit/2e815a2c9651e85cef4db26b0e0a47d5aca045e2))

### Performance Improvements

- **react-doctor:** ⚡️ restore performance score to 100 ([c642605](https://github.com/115jon/ralph-meet/commit/c642605c6f4fd5576445ec82b772ce7d5373e8bc))

## [1.13.0](https://github.com/115jon/ralph-meet/compare/v1.12.0...v1.13.0) (2026-06-29)

### Features

- **streaming:** ✨ show exact desktop share source details ([370eff1](https://github.com/115jon/ralph-meet/commit/370eff1bffad25cdac7a0a8e61224b0fa676b47a))
- **voice:** ✨ add viewer join notifications and stream hover previews ([4d96a6a](https://github.com/115jon/ralph-meet/commit/4d96a6abba3cf71e03adbd56939536470519ef1f))

### Bug Fixes

- **chat:** :bug: fix voice channel text chat cursor and exit animation ([3949a6b](https://github.com/115jon/ralph-meet/commit/3949a6bddf8cf0be07adbe129a5cfcc8be379883))
- **chat:** 🐛 keep instagram embed previews full-size ([6690af5](https://github.com/115jon/ralph-meet/commit/6690af560019520b4a8d3672466a4734126012e7))
- **chat:** 🐛 repair instagram embed previews ([315f51e](https://github.com/115jon/ralph-meet/commit/315f51e9b0911837ecfb76ba9b8dcec74dce6a54))
- **installer:** 🐛 harden windows installer and release metadata ([bdf2e52](https://github.com/115jon/ralph-meet/commit/bdf2e52d1dfa7d50fb7273fd0851358f34c86ba8))
- **installer:** 🐛 harden windows installer and release metadata ([962012b](https://github.com/115jon/ralph-meet/commit/962012b0e50f0e49ef6c2d54fe3ce26329f2fd5d))

## [1.12.0](https://github.com/115jon/ralph-meet/compare/v1.11.0...v1.12.0) (2026-06-28)

### Features

- **chat:** ✨ add direct instagram reel playback ([657b6c9](https://github.com/115jon/ralph-meet/commit/657b6c922abae8761fdacee1fbb6bc4cca9c467d))
- **embeds:** ✨ add instagram video support for shared embeds ([b5c4150](https://github.com/115jon/ralph-meet/commit/b5c4150e71a94165c0d270813ad6b078ec8fb03b))

## [1.11.0](https://github.com/115jon/ralph-meet/compare/v1.10.0...v1.11.0) (2026-06-28)

### Features

- **landing:** ✨ auto-fetch desktop releases from github api ([336c897](https://github.com/115jon/ralph-meet/commit/336c89782aec94a518855f02bba4dcd8840a6fdf))

## [1.10.0](https://github.com/115jon/ralph-meet/compare/v1.9.0...v1.10.0) (2026-06-28)

### Features

- **ui:** :lipstick: overhaul homepage interactive showcases and design system alignment ([8d623d5](https://github.com/115jon/ralph-meet/commit/8d623d50529239696b4ebcf551fb66a04d77df95))

## [1.9.0](https://github.com/115jon/ralph-meet/compare/v1.8.0...v1.9.0) (2026-06-28)

### Features

- **chat:** :sparkles: implement media safety filter and sensitive content blurring ([b0202b5](https://github.com/115jon/ralph-meet/commit/b0202b5db3b4b71368afaaa772f048f9a1dc1862))
- **chat:** ✨ add gif and sticker picker shortcuts ([e15990d](https://github.com/115jon/ralph-meet/commit/e15990da7737f98898ca47c614c15345a37456f0))
- **chat:** ✨ add klipy meme support to media picker ([f38d218](https://github.com/115jon/ralph-meet/commit/f38d218ebe234c81c5197a10bb08447af047a114))
- **chat:** ✨ add mp4 video favorites to clips ([3e5a48f](https://github.com/115jon/ralph-meet/commit/3e5a48fc1ffccc97d4da500e7e223bd09547c17f))
- **chat:** ✨ add per-user media content filters ([abb5d46](https://github.com/115jon/ralph-meet/commit/abb5d4629c34c1225887079eb4f7ccfe01f7bedf))
- **chat:** ✨ add trending entry and keyboard suggestions ([21cdcc4](https://github.com/115jon/ralph-meet/commit/21cdcc4767c74e27170b7cf42f29129a315652e9))
- **theme:** ✨ persist synced themes with preview drawer ([8e221c7](https://github.com/115jon/ralph-meet/commit/8e221c70747b2132173e76732900da9240f23136))
- **ui:** 🎨 add spider-man theme and fix emoji selection alignment ([780f0e0](https://github.com/115jon/ralph-meet/commit/780f0e0127e2eb8b13522194cd3430a7408222d1))

### Bug Fixes

- **chat:** 🐛 keep gif picker tabs from snapping back ([ceac6b8](https://github.com/115jon/ralph-meet/commit/ceac6b813e6c665a470a6d3cbcb7c9a78cd352d5))
- **chat:** 🐛 preserve clip duration and fix embed assertions ([4674d5a](https://github.com/115jon/ralph-meet/commit/4674d5ac1fda1aaf714b83ec5d7a897463916835))
- **chat:** 🐛 render embed emoji tokens and preserve selection ([742772c](https://github.com/115jon/ralph-meet/commit/742772c6473b2e8865366ebe99f71b81ceafacee))
- **soundboard:** 🐛 sync picker pause state with media controls ([c41ecf6](https://github.com/115jon/ralph-meet/commit/c41ecf63819779b355d6147ca80db9b7bbeeb782))

### Performance Improvements

- **vite:** ⚡️ make polling opt-in for local dev ([774a331](https://github.com/115jon/ralph-meet/commit/774a33182a7223d882337e4e27fb24b63dfb67a6))

## [1.8.0](https://github.com/115jon/ralph-meet/compare/v1.7.0...v1.8.0) (2026-06-27)

### Features

- **chat:** ✨ add recent reaction submenu for messages ([65ab523](https://github.com/115jon/ralph-meet/commit/65ab52394bccbe1615458a7972d9ead929504c5c))
- **theme:** :sparkles: add miku light and dark themes with accessibility improvements ([cff54dc](https://github.com/115jon/ralph-meet/commit/cff54dc51c8d82a3c005836bbaad4dc5eb769df5))

### Bug Fixes

- **chat:** 🐛 dedupe echoed message reactions ([01571a3](https://github.com/115jon/ralph-meet/commit/01571a387834ab6930f2762ce9960736ec8a73f1))
- **native-share:** 🐛 align process loopback audio init ([30359bf](https://github.com/115jon/ralph-meet/commit/30359bfe5a308887d4212230f7ca358ae2fcc30e))
- **native-share:** 🐛 stabilize wgc fallback and loopback audio ([9e5cd91](https://github.com/115jon/ralph-meet/commit/9e5cd915ec3c0213471c9ecee9a63e0da3b5ae34))
- **voice:** :bug: guard connected publisher sessions from global eviction ([a74bd41](https://github.com/115jon/ralph-meet/commit/a74bd4168961fdcf23f19f38c2e48aa24346dfa7))

## [1.7.0](https://github.com/115jon/ralph-meet/compare/v1.6.2...v1.7.0) (2026-06-25)

### Features

- **desktop-installer:** ✨ initialize c# installer bootstrapper ([118f8ab](https://github.com/115jon/ralph-meet/commit/118f8ab77f6f0485545a026b139bb9e12bd3f1a2))
- **desktop:** :building_construction: configure custom bootstrapper updater integration and release pipeline ([0cbe97f](https://github.com/115jon/ralph-meet/commit/0cbe97f1e3692ce182babbbe5b208fca2c6076da))
- **desktop:** ✨ implement standalone updater splash screen and fix window visibility ([78e8ca0](https://github.com/115jon/ralph-meet/commit/78e8ca063f30b56cd7778f8a871d2c4f91af1720))

### Bug Fixes

- **desktop:** :bug: fix window maximized flash on startup and resolve state restoration ([f6b6fcd](https://github.com/115jon/ralph-meet/commit/f6b6fcd39b5c3c2ecd31b1f6fd30dadf903d3c6c))
- **desktop:** :bug: prevent window maximize/fullscreen flash on startup ([5672e90](https://github.com/115jon/ralph-meet/commit/5672e90e79728d68d68562b169fa9b1f3a5478cf))
- **desktop:** 🐛 resolve updater window stacking and lifecycle issues ([6acf86e](https://github.com/115jon/ralph-meet/commit/6acf86e60fe68c7789d09ccea78610304438ea72))
- **desktop:** allow process loopback audio without game-capture-hook feature ([4b95ff1](https://github.com/115jon/ralph-meet/commit/4b95ff1ca383d449dc465ffc883565d63b7e883b))

## [1.6.2](https://github.com/115jon/ralph-meet/compare/v1.6.1...v1.6.2) (2026-06-24)

### Bug Fixes

- **desktop:** allow radio-browser in connect-src CSP ([a0e5fde](https://github.com/115jon/ralph-meet/commit/a0e5fde28be8c4a847d1d8381619d84fc1fb511f))

## [1.6.1](https://github.com/115jon/ralph-meet/compare/v1.6.0...v1.6.1) (2026-06-24)

### Bug Fixes

- **soundboard:** add radio to soundType typescript interfaces ([a5fa6b5](https://github.com/115jon/ralph-meet/commit/a5fa6b56c4ab878ea6431113a19a16e3b9e7f6cf))

## [1.6.0](https://github.com/115jon/ralph-meet/compare/v1.5.1...v1.6.0) (2026-06-24)

### Features

- **channel-sidebar:** ✨ show voice status as read-only for observers ([b0f5d19](https://github.com/115jon/ralph-meet/commit/b0f5d19147e9f3f6e5402cd5c93716330b95ce5b))
- **chat:** ✨ add animated send button to mobile message input ([ff69c12](https://github.com/115jon/ralph-meet/commit/ff69c12169f4bf0834b3f6852b3c2db26d1c0134))
- **chat:** implement fluid exit animations for more modals ([04aaa22](https://github.com/115jon/ralph-meet/commit/04aaa22c42102bfb211b96c945db071a369cbeb7))
- **chat:** improve mobile UX with fluid animations and hardware back support ([ab1ddbd](https://github.com/115jon/ralph-meet/commit/ab1ddbd4222285fc575147a5f451ae347b005e16))
- **desktop:** ✨ implement hybrid WGC pre-roll and process loopback audio ([5cf47ea](https://github.com/115jon/ralph-meet/commit/5cf47ea56b1317b620c056f96cd3f95d3b7c9831))
- **soundboard:** integrate Radio Browser API for live streaming stations ([ff60057](https://github.com/115jon/ralph-meet/commit/ff60057f008b0f1b0405842482264d4daf54a982))

### Bug Fixes

- **chat:** :bug: fix blank image previews for pasted and mobile uploads ([ca9332d](https://github.com/115jon/ralph-meet/commit/ca9332dd8257503054611a8e64fc8e22f6acecc9))
- **soundboard:** display radio station favicons and distinct styling in favorites view ([214c816](https://github.com/115jon/ralph-meet/commit/214c816b5037d03d6f8e5c74f56d862786120966))

## [1.5.1](https://github.com/115jon/ralph-meet/compare/v1.5.0...v1.5.1) (2026-06-23)

### Bug Fixes

- **chat:** 🐛 fix X embed inline video src url ([e80395a](https://github.com/115jon/ralph-meet/commit/e80395ab9dc2347381fa7b3ea2ebd9edb0c2d4aa))

## [1.5.0](https://github.com/115jon/ralph-meet/compare/v1.4.1...v1.5.0) (2026-06-23)

### Features

- **chat:** ✨ make X embeds with videos playable inline ([97f7f43](https://github.com/115jon/ralph-meet/commit/97f7f434920c8e708263ff1942cdf593f33155e5))

## [1.4.1](https://github.com/115jon/ralph-meet/compare/v1.4.0...v1.4.1) (2026-06-23)

### Bug Fixes

- **audio:** 🐛 suppress reconnect sound replays ([194554e](https://github.com/115jon/ralph-meet/commit/194554e0a1ed014976de4d1538639207ae553123))
- **ui:** :bug: prevent sticker reaction modal from growing horizontally ([e0e4284](https://github.com/115jon/ralph-meet/commit/e0e4284b53898321a522056af6a91f45aabdab41))

## [1.4.0](https://github.com/115jon/ralph-meet/compare/v1.3.1...v1.4.0) (2026-06-23)

### Features

- **share:** proxy TikTok embeds and improve oEmbed presentation ([5c7febc](https://github.com/115jon/ralph-meet/commit/5c7febcc54cf13499300b2cbf321d05dbf55194f))
- **soundboard:** ✨ add myinstants favorites and revamp now playing ui ([ad372d0](https://github.com/115jon/ralph-meet/commit/ad372d014e78031f1a7e8b0b1579effdec13adce))
- **soundboard:** ✨ revamp picker layout, favorites metadata, and add local previews ([e748fa5](https://github.com/115jon/ralph-meet/commit/e748fa53722c117633b62bc7b088bc5fafb8c8e1))
- **soundboard:** ✨ revamp ui, add metadata and light mode theming ([31647cc](https://github.com/115jon/ralph-meet/commit/31647cc1aed199e013291a89ffa6a6230b6e5459))
- **ui:** 💄 apply theme-aware glassmorphic styling to emoji picker ([881ef78](https://github.com/115jon/ralph-meet/commit/881ef7885448c5d7b7d623374d5c28b76162b76e))
- **ui:** 💄 apply theme-aware glassmorphic styling to gif picker ([fdfab43](https://github.com/115jon/ralph-meet/commit/fdfab4360cc0507eb4b23a9ebec86f36121293fd))

### Bug Fixes

- **share:** 🐛 prevent discord from hiding video descriptions via twitter:card ([98edf0b](https://github.com/115jon/ralph-meet/commit/98edf0b1c1825ac11d33ca48302e066a1edce072))
- **share:** proxy TikTok embed videos for Discord ([713e056](https://github.com/115jon/ralph-meet/commit/713e056a7995713f1e1354e57ae223b631ef1cbc))
- **share:** remove twitter:player to allow rich embeds with descriptions ([f5ad9f5](https://github.com/115jon/ralph-meet/commit/f5ad9f5a55febf224295e686c678e8be423b4dce))
- **soundboard:** :bug: prevent audio looping on network reconnect ([7e8d7af](https://github.com/115jon/ralph-meet/commit/7e8d7aff35f3b227f9005dfce6bfc5b53c987335))
- **soundboard:** use deterministic playback ID to optimize spam handling ([2e3dc82](https://github.com/115jon/ralph-meet/commit/2e3dc825a3474482d09dd3f237caab52f8fe3942))
- **ui:** 🐛 prevent soundboard tooltip from falsely triggering on focus restore ([456ba99](https://github.com/115jon/ralph-meet/commit/456ba99e85ad219673f98c351293ddfe8f3ef154))
- **ui:** 💄 standardize popover positioning and mobile bottom-sheet behavior ([4836366](https://github.com/115jon/ralph-meet/commit/4836366692e23865d90ee137395fbc069592faad))
- **ui:** resolve EmojiPicker clipping and standardize theme colors ([d2d420b](https://github.com/115jon/ralph-meet/commit/d2d420bc523dd4d03524719403dd6493a2d147cc))
- **voice:** allow fxtwitter and twimg external GIF hosts in VoiceAppEvent validation ([370afd1](https://github.com/115jon/ralph-meet/commit/370afd1fa75ac5c0e3ad662dbcdbe74cae1786c4))

## [1.3.1](https://github.com/115jon/ralph-meet/compare/v1.3.0...v1.3.1) (2026-06-22)

### Bug Fixes

- **share:** revert inline video and use theme colors for external embeds ([1456c45](https://github.com/115jon/ralph-meet/commit/1456c45e0615c112b8bd431a90f5f2ec10cbba8d))
- **voice:** 🐛 handle favorite gif status and reactions ([31fef7a](https://github.com/115jon/ralph-meet/commit/31fef7afbb5ac8de3dee3eb70ecc6d8b28a8f2aa))

## [1.3.0](https://github.com/115jon/ralph-meet/compare/v1.2.0...v1.3.0) (2026-06-21)

### Features

- **camera:** improve background segmentation accuracy and feathering ([24ba1de](https://github.com/115jon/ralph-meet/commit/24ba1de79027a6dff1f28335c3809c38892df467))
- **chat:** ✨ add server voice activity hover cards ([36a9bb9](https://github.com/115jon/ralph-meet/commit/36a9bb9d2d8f5ccc99a774f675f9a56b736e4a5b))
- **chat:** comprehensive emoji system with custom ai generation ([6c47fec](https://github.com/115jon/ralph-meet/commit/6c47fecf3e408c4d988e0c013ac6b1cdf952b156))

## [1.2.0](https://github.com/115jon/ralph-meet/compare/v1.1.1...v1.2.0) (2026-06-20)

### Features

- **voice:** add channel status and media vibes ([37185b0](https://github.com/115jon/ralph-meet/commit/37185b06a45822eeda447746c6a181172d45fc6e))

## [1.1.1](https://github.com/115jon/ralph-meet/compare/v1.1.0...v1.1.1) (2026-06-20)

### Bug Fixes

- **desktop:** mount update checker overlay ([8035e1c](https://github.com/115jon/ralph-meet/commit/8035e1c0584c7b250433e827a9f0a675a6b29a6e))

## [1.1.0](https://github.com/115jon/ralph-meet/compare/v1.0.3...v1.1.0) (2026-06-20)

### Features

- **chat:** add profile banners and nameplates ([7110bc5](https://github.com/115jon/ralph-meet/commit/7110bc551f68cf89b12b7eb27586a8d031b19fe0))

### Bug Fixes

- **chat:** preserve external and embedded media in channel media ([40648bc](https://github.com/115jon/ralph-meet/commit/40648bcc1f975994e382d67e1c3caf7327e73b61))
- **chat:** refresh external embed media and add viewer jump ([4f32efe](https://github.com/115jon/ralph-meet/commit/4f32efe2a3665d8b78c639e02f4bd52a7bebe746))
- **chat:** restore embed video controls and DMCA fallbacks ([644aaad](https://github.com/115jon/ralph-meet/commit/644aaad82835113696f7e1cb6110ba55b9113a1e))
- **chat:** stabilize virtual message jumps ([4b22d62](https://github.com/115jon/ralph-meet/commit/4b22d626dbcd419d4c1f0fb12dbfb066207a81d9))
- **ci:** use release-please changelog for github release ([3acbae4](https://github.com/115jon/ralph-meet/commit/3acbae40107f1b394df0808cb9a9f20f9d300e47))

## [1.0.3](https://github.com/115jon/ralph-meet/compare/v1.0.2...v1.0.3) (2026-06-19)

### Bug Fixes

- **desktop:** log fetch_update invocation ([ac75cb2](https://github.com/115jon/ralph-meet/commit/ac75cb2829f331271a6131b13459f53350b2017a))

## [1.0.2](https://github.com/115jon/ralph-meet/compare/v1.0.1...v1.0.2) (2026-06-19)

### Bug Fixes

- **ci:** fix PR label swap permission by using default token ([f1db2ff](https://github.com/115jon/ralph-meet/commit/f1db2ffc997af460f1dad206e69df09f6a16fd80))
- **ci:** trigger release-please for 1.0.2 ([5201083](https://github.com/115jon/ralph-meet/commit/5201083ef9e227120ea1e5b707e2117f71b03f7c))
- **desktop:** allow fetch_update and install_update IPC commands via ACL ([b2aeb1b](https://github.com/115jon/ralph-meet/commit/b2aeb1b2c8361927328614946ff7420dedc04b15))

## [1.0.1](https://github.com/115jon/ralph-meet/compare/v1.0.0...v1.0.1) (2026-06-19)

### Bug Fixes

- **ci:** handle autorelease labels to prevent blocks ([228f6cd](https://github.com/115jon/ralph-meet/commit/228f6cd0f3cea6f4f8b02c84de4b9d32be47d3ac))
- **ci:** trigger release-please after label removal ([753befc](https://github.com/115jon/ralph-meet/commit/753befc598ac07dec63ede8a49194d058152c858))
- **ci:** verify automated release pipeline ([08ca0b4](https://github.com/115jon/ralph-meet/commit/08ca0b4e66d4b892cf11d16d36cb5a671047f6ca))

## 1.0.0 (2026-06-19)

### ⚠ BREAKING CHANGES

- **voice:** The logging format in the browser console has changed significantly.
- **ws:** heartbeat wire format changed. Server and client must be deployed together.
- **api:** All `apiSuccess` calls now return raw JSON data instead of a `{ data }` wrapper. Client consumers relying on `res.json().data` unwrapping will now receive the direct object. `apiFetch` in `api-client.ts` no longer unwraps a `.data` field.

### Features

- ✨ thread sidebar ui polish and server settings fixes ([ee6464c](https://github.com/115jon/ralph-meet/commit/ee6464cc120a318892b93fe08263f6d9cb89c842))
- 🔌 auto-reconnect with full-screen splash overlay ([0ccdce8](https://github.com/115jon/ralph-meet/commit/0ccdce89eb9db5f588492305fbed3a3f8e3c39a0))
- Add optimistic UI for reactions, pins, and channel creation ([#16](https://github.com/115jon/ralph-meet/issues/16)) ([e43d764](https://github.com/115jon/ralph-meet/commit/e43d764055b6625f488e54d575da802c53ccd65f))
- **api:** ✨ apply global DO rate limit to uploads and invites ([28c7abc](https://github.com/115jon/ralph-meet/commit/28c7abceb88755576c400c97b93aed47eebf2906))
- **audio:** ✨ add shared spatial audio controls ([6bb8ca4](https://github.com/115jon/ralph-meet/commit/6bb8ca4a0af93172421d553f1724ec80f6d76e78))
- **audio:** ✨ improve explicit stream audio playback and always hear settings ([0cf62b0](https://github.com/115jon/ralph-meet/commit/0cf62b011875ef01129f8cbb193c0c521f4b1c26))
- **audit:** ✨ implement server audit log system ([021d750](https://github.com/115jon/ralph-meet/commit/021d75086f1dcd238b65d470e72a36c4a95f214c))
- **auth:** :sparkles: replace clerk with ralph auth ([410e777](https://github.com/115jon/ralph-meet/commit/410e7775035e55c75c0827ed183ab0ba70508f42))
- **auth:** ✨ add /sign-up route with preserved redirect context ([a776aae](https://github.com/115jon/ralph-meet/commit/a776aaef6effb5007547554dd23945c63284cc54))
- **auth:** protect chat routes and extract clerk theme ([011adb8](https://github.com/115jon/ralph-meet/commit/011adb850f687e2d283dec5e135577dd9524a51a)), closes [#12](https://github.com/115jon/ralph-meet/issues/12)
- **call:** :sparkles: navigate to dm channel on call accept ([aeae2b5](https://github.com/115jon/ralph-meet/commit/aeae2b5cac9ae2855381248f5d11f6a4e360679f))
- **call:** ✨ add "Start a Call" context menu with confirmation modal ([3b343ec](https://github.com/115jon/ralph-meet/commit/3b343ecbc0449d7c32ab6ea3545a549aa495eced))
- **call:** 🔊 stabilize SFU reconnection and cold-rejoin logic ([dfecd2f](https://github.com/115jon/ralph-meet/commit/dfecd2f05a786500bba358eca978d1024c5e4a13))
- **calls:** 💄 refine call UI states and context menus ([85bfd61](https://github.com/115jon/ralph-meet/commit/85bfd61e0289131b87e6c0ce51e8db15f119a084))
- **camera:** :sparkles: implement WebGL compositor and high-fidelity background blur ([dfd8253](https://github.com/115jon/ralph-meet/commit/dfd8253aea424f104352e5912f6d1adab2a2504a))
- **camera:** ✨ add animated camera backgrounds ([8cc193f](https://github.com/115jon/ralph-meet/commit/8cc193fa5021366e42c167133e9e4eecb359c319))
- **channels:** ✨ add drag-and-drop channel reordering ([769533e](https://github.com/115jon/ralph-meet/commit/769533e84ad2b5ce04fbacabfa1e07740681037c))
- **channels:** ✨ implement channel overview settings & Discord-style context menu ([f6761b2](https://github.com/115jon/ralph-meet/commit/f6761b2f448662a6e026df368a12fa4f54c1a1ab))
- **channels:** implement channel permission overrides ([73112e8](https://github.com/115jon/ralph-meet/commit/73112e839033d59a79737336d5782acc08aebc79))
- **chat:** :lipstick: render visual reconnection indicators for sidebar voice members ([66d89c7](https://github.com/115jon/ralph-meet/commit/66d89c70c9f6e7ca45b42940a96de9d73d0da671))
- **chat:** :sparkles: implement persistent search history in gif picker modal ([df1c1ba](https://github.com/115jon/ralph-meet/commit/df1c1ba2f424d4816d6e8a9c85e8e1caf2f99853))
- **chat:** :sparkles: improve X and TikTok embed presentation ([337b2e5](https://github.com/115jon/ralph-meet/commit/337b2e5906e07f92648ae3f1226d50e19314f674))
- **chat:** :sparkles: integrate desktop notification state synchronization on chat store events ([00f279c](https://github.com/115jon/ralph-meet/commit/00f279cc29b79a2e0769269f14ffb659bd46971b))
- **chat:** :sparkles: isolate user voice activity and visual reconnects in DM call region ([c739960](https://github.com/115jon/ralph-meet/commit/c73996007ade3aab2157d689105605ba4f6ff324))
- **chat:** :sparkles: scroll-position restore with debug instrumentation ([defe121](https://github.com/115jon/ralph-meet/commit/defe121b2ee6dd57f6caa86d8f4376c471e944e6))
- **chat:** :sparkles: support attachment counts in reply previews and enhance command menu search ([f6c19a4](https://github.com/115jon/ralph-meet/commit/f6c19a47385d38fd37bbd87ab2c15cb562ec15a4))
- **chat:** :sparkles: track message visibility to clear unread counts and improve scroll behavior ([ae39213](https://github.com/115jon/ralph-meet/commit/ae39213379ee1c1000338f3c3b2a4cf5f9442146))
- **chat:** ↕️ bi-directional infinite scroll in detached mode ([84bf3c0](https://github.com/115jon/ralph-meet/commit/84bf3c0161e445a6e7fda8dfaf41b0724fa3efba))
- **chat:** ✨ add arrow-up to edit last own message ([a0dec94](https://github.com/115jon/ralph-meet/commit/a0dec94af3ae26385265994d5cf35333ce72e63f))
- **chat:** ✨ add custom video player, channel drag reorder, and icon upload hardening ([9a76454](https://github.com/115jon/ralph-meet/commit/9a7645452408ba6935245a1364271ec9a2cf633f))
- **chat:** ✨ add GIF picker ([9407ae1](https://github.com/115jon/ralph-meet/commit/9407ae119ef0a08b9b8b5be482bb17200cf52479))
- **chat:** ✨ add klipy gif provider support ([7aec177](https://github.com/115jon/ralph-meet/commit/7aec177c91ce8b1ed0ffd5446d8e972996b220e0))
- **chat:** ✨ add quick switcher and harden access control ([4c375aa](https://github.com/115jon/ralph-meet/commit/4c375aa60433d17965fc02415ddd94b22c133c24))
- **chat:** ✨ add unread message separator and banner ([78dee6d](https://github.com/115jon/ralph-meet/commit/78dee6d05f828f5d17bd787bf5d2229da381d77c))
- **chat:** ✨ implement media cache, tab keep-alive, and clip play controls ([2c89380](https://github.com/115jon/ralph-meet/commit/2c89380e52a80a72a862625c805a50a903b26829))
- **chat:** ✨ implement message embeds and removal functionality ([6f8f15c](https://github.com/115jon/ralph-meet/commit/6f8f15c1410e325a239d48d2ba9defac50c42ff8))
- **chat:** ✨ implement real-time invites and dynamic user resolution ([ffcf080](https://github.com/115jon/ralph-meet/commit/ffcf080d80581db2783acacfae9abbc355506003))
- **chat:** ✨ interactive mentions with hover tooltips and profile popovers ([be9a44b](https://github.com/115jon/ralph-meet/commit/be9a44b2f8ed4ae195efb9a9c34a16430dae5d61))
- **chat:** ✨ mention autocomplete, rendering, and background fix ([7266890](https://github.com/115jon/ralph-meet/commit/7266890aba9a765bafe05c4ed2d5999082d82139))
- **chat:** ✨ show display names across chat surfaces ([0c0cc56](https://github.com/115jon/ralph-meet/commit/0c0cc561c8fb078d0a0145769cdba8070e9cee6b))
- **chat:** 🎯 anchor fetch for jump-to-unloaded-message ([d4b3889](https://github.com/115jon/ralph-meet/commit/d4b3889c895cfb6b0a5f51e08e10f8409963f6da))
- **chat:** 🐛 attempt to stabilize detached programmatic jump scroll ([e2f4232](https://github.com/115jon/ralph-meet/commit/e2f4232d013eca6ba7d7b9381121ce7893e474cf))
- **chat:** 🔊 add message received sound and unified audio interaction ([3f9b831](https://github.com/115jon/ralph-meet/commit/3f9b83124908df464d25929face58fab6dfb64fd))
- **chat:** 🔨 add ban option to message and member context menus ([be4ae62](https://github.com/115jon/ralph-meet/commit/be4ae629e6a292f623b0a45fa4578be4a3a54c7d))
- **client:** improve DM channel UI and details pane ([a5b119f](https://github.com/115jon/ralph-meet/commit/a5b119f72ebc9159868669ac8fe6e5a8b3d97eba))
- **db:** ✨ add display_name field to users and api endpoints ([4857c7d](https://github.com/115jon/ralph-meet/commit/4857c7d2aabd294bb1a7ac2e92b599a9458bd660))
- **db:** schema drift sync migration for production D1 ([79ebcee](https://github.com/115jon/ralph-meet/commit/79ebcee3f7c9519763920b332e388b7180553f1d))
- **demo-room:** ✨ add ephemeral chat with GIF support ([1609dda](https://github.com/115jon/ralph-meet/commit/1609ddac61bd03d4e6f62fcd90731ff4e898542b))
- **desktop:** :package: vendor mediapipe assets locally for CEF compatibility ([0774e2c](https://github.com/115jon/ralph-meet/commit/0774e2ca5e6c661d5f02b0cb8a24e766b24549a5))
- **desktop:** :sparkles: add desktop notification settings toggling and tray sync helpers ([0e67a0f](https://github.com/115jon/ralph-meet/commit/0e67a0fc8c7586cb7ad89b6e3583b91da7279c87))
- **desktop:** :sparkles: add native video device enumeration via media_devices ([1563398](https://github.com/115jon/ralph-meet/commit/156339848277662ea96ba5096e8eb143bb1a1a65))
- **desktop:** :sparkles: implement system tray notification overlays and badge counter ([9602149](https://github.com/115jon/ralph-meet/commit/96021497970b4af5a7d9afff658566e8ae43286e))
- **desktop:** :sparkles: integrate manual update checker UI in Settings ([bf89374](https://github.com/115jon/ralph-meet/commit/bf89374b5c8abcbc86586712602490478d0b9d0d))
- **desktop:** ✨ add native OS notifications and post-save profile refresh ([b39d8ae](https://github.com/115jon/ralph-meet/commit/b39d8aef6739b5f1f50fd670d7a9200d996629bb))
- **desktop:** ✨ add OS settings tab with autostart, close-to-tray, and start-minimized ([2043ac6](https://github.com/115jon/ralph-meet/commit/2043ac6e68992a771477c72b4bf8164ac3f63b1b))
- **desktop:** ✨ add Tauri 2 desktop client with cross-platform auth and WebSocket support ([3d39985](https://github.com/115jon/ralph-meet/commit/3d3998503bf407aa785111cdab4dceb5e264b537))
- **desktop:** ✨ add theme-aware desktop splash screen ([ca9c6e0](https://github.com/115jon/ralph-meet/commit/ca9c6e057559bebbda280f947ad434c0f5ce6670))
- **desktop:** ✨ implement native Windows invisible-tray hack via layered transparency ([536e956](https://github.com/115jon/ralph-meet/commit/536e9566f541dec403b3ebc08e8194334e9c6c7d))
- **desktop:** ✨ minimize to tray on window close ([97193a2](https://github.com/115jon/ralph-meet/commit/97193a258f8ef3aeab3403db135475a48566c4f7))
- **desktop:** ✨ open external links in system browser ([ed3f7af](https://github.com/115jon/ralph-meet/commit/ed3f7af328cd542774d1ab8b0cddd4672bf8d2a8))
- **desktop:** ✨ vendor tauri-plugin-notification and sync unread state ([9252e7d](https://github.com/115jon/ralph-meet/commit/9252e7d38f1f32c457602b5c109f03422efa7395))
- **desktop:** ✨ Vulkan game capture + Discord-compatible hooking ([602509e](https://github.com/115jon/ralph-meet/commit/602509e4d3a8551d2058c2e50744085c353de136))
- **desktop:** 🏗️ migrate tauri renderer from webview2 to CEF ([ad18de8](https://github.com/115jon/ralph-meet/commit/ad18de869a45eb7667c08e37d8875c2dbf1cdcd7))
- **desktop:** 💾 persist window size and position across restarts ([45718b7](https://github.com/115jon/ralph-meet/commit/45718b7ec9851dd5ed7830fbaf0ee0de51ae3c79))
- **desktop:** 🔄 wire auto-update via tauri-plugin-updater ([9919623](https://github.com/115jon/ralph-meet/commit/9919623a9d0fc99ec541430e89861c34f8572a08))
- **desktop:** 🔐 browser-based sign-in with native Clerk sessions ([2f3e4cf](https://github.com/115jon/ralph-meet/commit/2f3e4cf54f2ae72331f5e931ded2ffee13e66918))
- **desktop:** 🔔 add system tray with unread notification badge ([f37e84c](https://github.com/115jon/ralph-meet/commit/f37e84c1b1111c58e37c8b44a8f620bc5255caa5))
- **desktop:** 🔗 invite deep-links + reworked invite UI with accept button ([28ce0b0](https://github.com/115jon/ralph-meet/commit/28ce0b0fb934514ca9647e0e2d9aef282abdfc90))
- **desktop:** implement hardware-accelerated WMF H.264 encoder for screen sharing ([787e321](https://github.com/115jon/ralph-meet/commit/787e3216bb9fafebe86795ded9aeb824ef91d834))
- **desktop:** zero-overhead native game-capture hook screen share ([32aec68](https://github.com/115jon/ralph-meet/commit/32aec687e4e007dacc6dea78be0ff76a5245cef7))
- **embeds:** :sparkles: add on-demand direct TikTok player with iframe fallback ([ab44a89](https://github.com/115jon/ralph-meet/commit/ab44a89201bd1b68c7c48211fcd0653f3fdcf90c))
- **embeds:** :sparkles: TikTok oEmbed player URLs and custom video controls ([5087aee](https://github.com/115jon/ralph-meet/commit/5087aee4b653817a3bc385c976eeb5b4ba9b8919))
- **gif:** :sparkles: add search suggestions and autocomplete to gif picker ([1415af3](https://github.com/115jon/ralph-meet/commit/1415af3f3340d20b25a5d7526c792b9f1bc250e6))
- **gifs:** :sparkles: add back button from search to categories ([9cb1875](https://github.com/115jon/ralph-meet/commit/9cb18758966bcea24dd0f54ccbfc6ba27c2e9120))
- **gifs:** :sparkles: stabilize clip detection and persist duration in favorites ([0a1cffc](https://github.com/115jon/ralph-meet/commit/0a1cffc69e12bba13485c1993ab4fb0751ac43a6))
- **home:** ✨ overhaul Home/DM UX with full-width FriendsView ([84ed315](https://github.com/115jon/ralph-meet/commit/84ed3157660bb21e28ae74b707b29e1702de4289))
- implement RBAC roles system and enhance user profiles ([1d09fb8](https://github.com/115jon/ralph-meet/commit/1d09fb8d7139da429215d25b58cf5d5d52089743))
- **mobile:** :iphone: enforce safe area padding across chat components ([8cd15e2](https://github.com/115jon/ralph-meet/commit/8cd15e262ec786568a15381207b45c72f3d22db5))
- **mobile:** :lipstick: refine UI components for mobile responsiveness ([86071a6](https://github.com/115jon/ralph-meet/commit/86071a606c0c611d33b51941b76737e1e7edfedd))
- **mobile:** ✨ add full-screen profile sheet for mobile member views ([24063b1](https://github.com/115jon/ralph-meet/commit/24063b1b56642d42d2d604b76d38ea1ba47f8932))
- **mobile:** ✨ fix Clerk auth flow with session persistence ([45173f3](https://github.com/115jon/ralph-meet/commit/45173f3097939cb50c0476607c0528931b60c69b))
- **mobile:** ✨ implement safe area view with tauri plugin ([bab70fb](https://github.com/115jon/ralph-meet/commit/bab70fb91e23d6102a12bd9a1a2e6cf0695ed3f2))
- **mobile:** use native onBackButtonPress API for Android navigation ([b98400d](https://github.com/115jon/ralph-meet/commit/b98400d6563210c36cd67b1e062d6479c2f5b412))
- **notifications:** ✨ add Discord-style notification badges across UI ([f8d68a7](https://github.com/115jon/ralph-meet/commit/f8d68a7a52c8e9808821bb9256dfceb060e5b223))
- **notifications:** ✨ add quick win UX enhancements ([087436b](https://github.com/115jon/ralph-meet/commit/087436bf05dfc4f181d4866865b16d9ca2a1f936))
- **notifications:** 🔔 add [@mention](https://github.com/mention) and reply notification system ([14e4ba9](https://github.com/115jon/ralph-meet/commit/14e4ba9ad98c0573a093ea7c6c9047c22df4e791))
- **profile:** :sparkles: broadcast updated_at on avatar change and profile sync ([7a64c3c](https://github.com/115jon/ralph-meet/commit/7a64c3c9c8c2cfc5d3ced346e7966f0bd7a3cbe3))
- **profile:** display mutual friends and servers with avatars ([9a86603](https://github.com/115jon/ralph-meet/commit/9a866033cfc87ccf80c0be9f356146c2515032f3))
- rebuild demo room on modern voice components ([d649c4f](https://github.com/115jon/ralph-meet/commit/d649c4f8df0958be2a40e94c9db4e5dae90049de))
- resolve desktop build asset URLs ([5e614a9](https://github.com/115jon/ralph-meet/commit/5e614a91fd9151cad0189ad729bc9e236727a90a))
- **screen-share:** ✨ wire change source button to desktop screen picker ([b1f894d](https://github.com/115jon/ralph-meet/commit/b1f894d1f5e0605174775f326b9d1a81f5c5b194))
- **screenshare:** ✨ unify desktop and web screenPicker modals ([fca36c2](https://github.com/115jon/ralph-meet/commit/fca36c24c4dfdb80cbfcd918c3c1e68843dacb18))
- **scroll:** ♻️ implement correct scroll restoration & read state logic ([09a5065](https://github.com/115jon/ralph-meet/commit/09a50655fb6d4ff07b617e8f9059c16f3e681483))
- **security:** 🔒 add rate limiting, ban system, and permission helper ([6120011](https://github.com/115jon/ralph-meet/commit/6120011d7ae07f1d399ffca8636348531324f772))
- **server:** ✨ add server icon upload with R2 storage ([dbc7dea](https://github.com/115jon/ralph-meet/commit/dbc7dea97205b2a5406bf95b2c0f54e53811f8e0))
- **settings:** implement devices tab with clerk session management ([a4619fe](https://github.com/115jon/ralph-meet/commit/a4619fe82241a5cbfc1b61ad12407d139e8b97cf))
- **sfu-client:** 🏗️ add WebRTC fault tolerance with grace timers and network recovery ([b4f0720](https://github.com/115jon/ralph-meet/commit/b4f072079c0250b3b5fc9a1cbcaa0dc14caed8be))
- **share:** :sparkles: add public message snapshots ([37966d4](https://github.com/115jon/ralph-meet/commit/37966d4d4207017be070e3a9ee377a42ac0829c0))
- **soundboard:** ✨ add pause/resume, volume control, and mute sync ([9d41dca](https://github.com/115jon/ralph-meet/commit/9d41dca9506758df71c9fd65c07b132087c754f1))
- **soundboard:** ✨ persist server soundboard clips ([b03626d](https://github.com/115jon/ralph-meet/commit/b03626dac7ab09f934c5a907b8d8524485f034ac))
- **sounds:** ✨ add synthesized sound effects for voice and notifications ([6403577](https://github.com/115jon/ralph-meet/commit/6403577385311768818e6689c79fb1b30e3139a9))
- **threads:** ✨ add message thread sidebar with reply count badges ([fdc28bf](https://github.com/115jon/ralph-meet/commit/fdc28bf10b7ee7c8da4cb7dce34b06a5c0d35b64))
- **ui:** :sparkles: display names, link context menu, and voice channel routing ([a242c65](https://github.com/115jon/ralph-meet/commit/a242c65016beb86628319952b9b05d9d1e307107))
- **ui:** ✨ add stream loading indicator ([f8809f3](https://github.com/115jon/ralph-meet/commit/f8809f307e74d6c0154830707c7082b3c2f7f48d))
- **ui:** ✨ integrate universal splash screen across web and desktop ([eaebb14](https://github.com/115jon/ralph-meet/commit/eaebb14b1609a93aa297937101e5b0626b231091))
- **ui:** ✨ remove uptime counter from dm call ui ([c580cfe](https://github.com/115jon/ralph-meet/commit/c580cfeccd1802b435d50a4d2384e85d1671344d))
- **ui:** ✨ update chat and member lists to prioritize display names ([967dd38](https://github.com/115jon/ralph-meet/commit/967dd38ab9a64f3de2f9edfe220ef6edafd8c5f7))
- **ui:** 🎨 custom video player for media viewer ([5e47264](https://github.com/115jon/ralph-meet/commit/5e472641368232fac0b0ea6a2f63f66b4b5742d2))
- **ui:** 🎨 revamp DM call region and unified voice grid ([293c32e](https://github.com/115jon/ralph-meet/commit/293c32e5c1b842f6b56f69cf3741e645f52e2952))
- **ui:** 🎬 add video support to media tab and image viewer ([026d3e0](https://github.com/115jon/ralph-meet/commit/026d3e0a467ecf4931613d7189a2643d30334112))
- **updater:** :sparkles: integrate tauri updater plugin with CI release pipeline ([b32c826](https://github.com/115jon/ralph-meet/commit/b32c8260ec77092aadb443aa093db609c90c1438))
- **uploads:** ✨ unrestricted file uploads with smart file icons ([9ea4d9d](https://github.com/115jon/ralph-meet/commit/9ea4d9dc55a21100149d28cdea74e853b0c600da))
- **voice:** :sparkles: add activities and soundboard controls ([3fd316a](https://github.com/115jon/ralph-meet/commit/3fd316a295fb6a0e3fbddb09cce310c54d5f10c9))
- **voice:** :sparkles: support clerk-less room modes, set track controls, and restore voice DTX ([e20e7b2](https://github.com/115jon/ralph-meet/commit/e20e7b230cdb808742393f00e410f7543c2f14ff))
- **voice:** ⚡️ optimize latency and implement scoped logging ([93144c4](https://github.com/115jon/ralph-meet/commit/93144c41873173ce3f111040922acbe7f651f751))
- **voice:** ✨ add real-time GIF/sticker/clip reactions in voice calls ([df032f1](https://github.com/115jon/ralph-meet/commit/df032f1c1af362d89d5cfe21c254291094e0cff0))
- **voice:** ✨ add server-side uptime tracking for voice channels and calls ([d244885](https://github.com/115jon/ralph-meet/commit/d244885aa11702da8192638291873160424e4145))
- **voice:** ✨ add voice switch confirmation modal ([8790896](https://github.com/115jon/ralph-meet/commit/8790896f7ca529cfaad35399c6f55d7b298fd02a))
- **voice:** ✨ sync VAD sensitivity and add mic test widget ([be6f5a5](https://github.com/115jon/ralph-meet/commit/be6f5a5e4cdd841930f423853b10f42f99aca538))
- **worker:** :sparkles: implement voice reconnect grace period and dynamic alarm scheduling ([1a946e0](https://github.com/115jon/ralph-meet/commit/1a946e040ee4c72561d98b929d85250dddd60de4))
- **worker:** 🔧 create custom server entry with DO exports and WS routing ([ad2860b](https://github.com/115jon/ralph-meet/commit/ad2860b42315cf821ffd1ede8d244cbe3d1f4f99))

### Bug Fixes

- `scrollToIndex` and `initialTopMostItemIndex` now correctly add `firstItemIndex` to the 0-based array index. ([4812872](https://github.com/115jon/ralph-meet/commit/4812872e0c124231643572e1267507a05bf7683a))
- 🐛 fix server icon 404, thread sidebar layout, and reply count updates ([2d43e6f](https://github.com/115jon/ralph-meet/commit/2d43e6fd99bd7bc506dcbf07f29eacdef28d8605))
- 🐛 misc fixes for media devices, voice settings, and modal components ([9bea61b](https://github.com/115jon/ralph-meet/commit/9bea61bb6b0f76e17af7e55bad2270da0ab40d41))
- 🐛 reload data on gateway reconnect + add updater permissions ([c6a6eec](https://github.com/115jon/ralph-meet/commit/c6a6eec77276c2ebcd0258b55b083748aa09192c))
- 🐛 resolve TypeScript errors in service layer type signatures ([de1a2a2](https://github.com/115jon/ralph-meet/commit/de1a2a2cb78aadd00305c0a1fdbe1047fca7526f))
- 🔧 add client-side shims for server/desktop-only modules ([d2c3bb0](https://github.com/115jon/ralph-meet/commit/d2c3bb089b62977c1936cf9fe847f9aadfa767a4))
- **api:** :bug: fix desktop camera backgrounds CORS cache-poisoning ([7d9d1d5](https://github.com/115jon/ralph-meet/commit/7d9d1d5df248d14d95b3e687dcd909a426ec31c4))
- **api:** 🐛 fix media tab returning empty results ([a24ff68](https://github.com/115jon/ralph-meet/commit/a24ff68a9e1d11c6b96a4070794f57cf1d9a2605))
- **api:** 🔒 close permission gaps and DRY up inline permission queries ([0fe710d](https://github.com/115jon/ralph-meet/commit/0fe710d40233afc25818cd27a4401a2f8c71859f))
- **api:** 🔒 enforce SEND_MESSAGES, ADD_REACTIONS, ATTACH_FILES permissions ([211cdd5](https://github.com/115jon/ralph-meet/commit/211cdd52139908284a293555b0c050a309a2cc97))
- **api:** Unwrap JSON '{ data }' envelope returned from apiSuccess in all fetch actions ([60d691f](https://github.com/115jon/ralph-meet/commit/60d691f5c9b64ed4fb2c4fbcbd756dde54094e29))
- **app:** :bug: prevent logout restore and update cta ([263cb56](https://github.com/115jon/ralph-meet/commit/263cb56f454b020e485ea0ed5773c92177bb2c82))
- **audio:** ⚡️ implement websocket resume grace period and hibernation optimizations ([a8d35a9](https://github.com/115jon/ralph-meet/commit/a8d35a9c62bf81ee3004f0ed73231c49ac2dfb3a))
- **audio:** rework chromium stereo mic and noise gate constraints ([5f47e5c](https://github.com/115jon/ralph-meet/commit/5f47e5c12e17f56fd3fc33106a30fd5fadfb5219))
- **auth:** :bug: finish kova auth rebrand ([ec301c5](https://github.com/115jon/ralph-meet/commit/ec301c51ec61bf651b6829d47f9ddc788deefe2d))
- **auth:** :bug: migrate meet to kova auth ([53927fc](https://github.com/115jon/ralph-meet/commit/53927fc59baefe008dca2f45a8ce334840e3dc4e))
- **auth:** :bug: stabilize Ralph Auth handoff ([150b4a2](https://github.com/115jon/ralph-meet/commit/150b4a2ab9736f12a772629f3c84db9caf18a9cb))
- **auth:** :bug: use app-local sign-out to preserve desktop session ([ea2b473](https://github.com/115jon/ralph-meet/commit/ea2b4737a0299d57abf7ce72487e60d96d823e2f))
- **auth:** 🐛 prevent tokenless desktop handoff ([ecab9d7](https://github.com/115jon/ralph-meet/commit/ecab9d71f11aadccdcaa711edb8c033cba5d709c))
- **auth:** 🔧 fix Clerk env var name and router getRouter export ([4a04a3c](https://github.com/115jon/ralph-meet/commit/4a04a3c3e3113c2e6056e300909f4d5f3123dbc5))
- **avatar:** merge D1 profile on load to prevent Clerk sync race conditions ([c9a3108](https://github.com/115jon/ralph-meet/commit/c9a31088a898d17b11ee82a3be94f8a868dc20fb))
- **build:** replace ralph-auth vite alias with vendored packages/kova-react ([b37aefd](https://github.com/115jon/ralph-meet/commit/b37aefd63b656d5f0cc31c7c6c43b0d27b6adb01))
- **call:** :bug: resolve diagonal tearing artifact in Chromium ([a06ef04](https://github.com/115jon/ralph-meet/commit/a06ef042e72106ac7d9384f8be1ccba5604961d9))
- **call:** :lipstick: refine UI presentation during ringing states ([44556b2](https://github.com/115jon/ralph-meet/commit/44556b26730ddce9ced15fc419402334ae7381b4))
- **call:** allow caller to stay when callee declines and make UI theme-aware ([92121a1](https://github.com/115jon/ralph-meet/commit/92121a1012a8b8f537122b3fea8b251204e61c24))
- **call:** allow users to stay in active calls when partner leaves ([8a51736](https://github.com/115jon/ralph-meet/commit/8a5173652a1e050603a2c9336f2502b4de5e2d05))
- **chat:** :bug: constrain invisible status cutout to badge ([d5c7499](https://github.com/115jon/ralph-meet/commit/d5c74993ef5d856316e7a2cf92b2aacb773ff8af))
- **chat:** :bug: fix gif picker layout shifts and recursive load-more loops ([9dc763d](https://github.com/115jon/ralph-meet/commit/9dc763d9381182afaf5ad2cf167ac8137dde1639))
- **chat:** :bug: remove duplicate screen share modal import ([86b7ccf](https://github.com/115jon/ralph-meet/commit/86b7ccf485d66de564e5e1382b2f6ba8896c1016))
- **chat:** :bug: use stable tiktok player embeds ([4ba1f86](https://github.com/115jon/ralph-meet/commit/4ba1f860a99f368321c6d299a893646dc505e96c))
- **chat:** ✨ atomic cursor navigation and input alignment ([5b11891](https://github.com/115jon/ralph-meet/commit/5b11891853142669be5c4334535f261cc573f65a))
- **chat:** 🐛 fix auto-scroll anchoring when message height changes ([268359e](https://github.com/115jon/ralph-meet/commit/268359eaafbc6160ed7e5c39f7a71ca7a2de2970))
- **chat:** 🐛 fix itemContent index crash during forward pagination ([31dce3b](https://github.com/115jon/ralph-meet/commit/31dce3b854ea3e2c51f06b7c522481a6eaaf47dc))
- **chat:** 🐛 fix jump from detached anchor to detached anchor ([daca97e](https://github.com/115jon/ralph-meet/commit/daca97e44a182c8e2ab25473c35d1e67f523fffa))
- **chat:** 🐛 fix jump-to-loaded-message inside detached window ([4812872](https://github.com/115jon/ralph-meet/commit/4812872e0c124231643572e1267507a05bf7683a))
- **chat:** 🐛 fix virtuoso initial scroll by forcing remount on anchor hops ([5074e42](https://github.com/115jon/ralph-meet/commit/5074e420038fcfa26c490c79adaad3a01c64f1cf))
- **chat:** 🐛 harden role and moderation enforcement ([c6dc897](https://github.com/115jon/ralph-meet/commit/c6dc89776d6a8bea9a4cfc3281ef735ebdda3664))
- **chat:** 🐛 keep display names in social payloads ([92fc704](https://github.com/115jon/ralph-meet/commit/92fc70439ae76f4ff9d8a4cf8f3562d97645b8ff))
- **chat:** 🐛 mention navigation, undo history, and tooltips ([99ff668](https://github.com/115jon/ralph-meet/commit/99ff6689ed8170a8a4292810e671d696bb836c14))
- **chat:** 🐛 mention undo history, bounds, and tooltip bg ([f670360](https://github.com/115jon/ralph-meet/commit/f6703606411ea18c876dc4d601ce19678969ff7d))
- **chat:** 🐛 preserve display names across realtime surfaces ([0912811](https://github.com/115jon/ralph-meet/commit/09128111de0f03b3fee0c2b76087c16880ffd02d))
- **chat:** 🐛 prevent video attachment from causing horizontal overflow ([1bfd204](https://github.com/115jon/ralph-meet/commit/1bfd2043681bb59a7968f6dc69608314d24bada7))
- **chat:** 🐛 refine mention behavior and UI ([8d451a0](https://github.com/115jon/ralph-meet/commit/8d451a0e72364bfb3888c1b1b8a8fe1eb5796400))
- **chat:** 🐛 replace react-virtuoso with virtua and fix scroll restoration ([6a80059](https://github.com/115jon/ralph-meet/commit/6a8005973ca363493b8bcdea265fccd671988a08))
- **chat:** 🐛 resolve remaining display name flashes ([1e42422](https://github.com/115jon/ralph-meet/commit/1e4242283963c4d257de2d36a73d6ba1d18f4737))
- **chat:** 🐛 resolve state sync and list rendering issues ([fd3a4d5](https://github.com/115jon/ralph-meet/commit/fd3a4d5ea1ac8eaf56aaa2cfaa508d13e542e546))
- **chat:** 🐛 resolve typing input re-render cascade and 204 parse error ([6b54e07](https://github.com/115jon/ralph-meet/commit/6b54e07d1830ab7b77b09e2c61d04551ef5e29c7))
- **chat:** 🐛 robust twin-div mention input architecture ([1bb9f71](https://github.com/115jon/ralph-meet/commit/1bb9f71269d6b7929b05513993b90958955383f6))
- **chat:** 🐛 sync member role updates ([9a70f56](https://github.com/115jon/ralph-meet/commit/9a70f5698b387604c5bfc85a0005dd3855d50ad8))
- **chat:** 🐛 track firstItemIndex as state to fix forward pagination ([d78c5b1](https://github.com/115jon/ralph-meet/commit/d78c5b1c01544c48265838efc25ef52a57b24e86))
- **chat:** 💄 improve URL handling and prevent mention triggers in links ([59cff3c](https://github.com/115jon/ralph-meet/commit/59cff3ca18a3f83a6b55ddb0baeb46fbd5fc4d00))
- **chat:** resolve Zustand render loop & gateway instability ([863be80](https://github.com/115jon/ralph-meet/commit/863be80bbf70c67c558a546b37d46afbf3f199b8))
- **client:** Local avatar UI now instantly reflects custom uploads ([6574edc](https://github.com/115jon/ralph-meet/commit/6574edce0748bfcb345085121f998e6b6a3c6935))
- conditionally apply tauri shims so real native plugins actually load in the Tauri environment ([d24cde5](https://github.com/115jon/ralph-meet/commit/d24cde56de5192ff0f3952ea9497be9888bd36d4))
- **deps:** remove remaining file: ralph-auth refs from mobile and lockfile ([917a4df](https://github.com/115jon/ralph-meet/commit/917a4dffdcfedfe61cbf52f10266c47f20e8db64))
- **desktop-auth:** 🐛 stabilize native session handoff ([0486415](https://github.com/115jon/ralph-meet/commit/048641578f596cb155d915ea77ef1663c2b80ae4))
- **desktop-cef:** :bug: restore stable gpu compositor startup ([f6fe95a](https://github.com/115jon/ralph-meet/commit/f6fe95a37fe09e33d54d493a2550c297bdad9eab))
- **desktop:** :bug: harden login listener cleanup and add voice join tracing ([737e6eb](https://github.com/115jon/ralph-meet/commit/737e6eb35b2f3c349d271ac146f50c9b69171c9c))
- **desktop:** :bug: preserve recovery screen sharing work ([5d238ba](https://github.com/115jon/ralph-meet/commit/5d238ba3bb68e41d68326cbfdd1a25e6bfa259b3))
- **desktop:** :bug: preserve source changes while streaming ([00b24a0](https://github.com/115jon/ralph-meet/commit/00b24a0bfb5ac687dd4dc77582413b68b3bcc07c))
- **desktop:** :bug: ship working CEF desktop installer ([8be2b4d](https://github.com/115jon/ralph-meet/commit/8be2b4d4999476de51b3aba5faf26bf19946d80b))
- **desktop:** :bug: stabilize screen share control path ([e2b5823](https://github.com/115jon/ralph-meet/commit/e2b582333dcf3f1b9ac4dab1692790ba6aa7d357))
- **desktop:** 🐛 auto-retry API calls on 401 with fresh Clerk token ([eaf2fff](https://github.com/115jon/ralph-meet/commit/eaf2fffa7985bc24dba062499d30aec3b5c27dba))
- **desktop:** 🐛 avoid stripping origin for external media urls in tauri ([0d87825](https://github.com/115jon/ralph-meet/commit/0d87825570eba2abff2a3a152458ed374ee410c4))
- **desktop:** 🐛 commit game-capture hook on real present, not install ([9fed1cd](https://github.com/115jon/ralph-meet/commit/9fed1cd59f770a3587cb8360a4a4f3aec951bf75))
- **desktop:** 🐛 correct kova-react alias path in desktop config ([17a4e7d](https://github.com/115jon/ralph-meet/commit/17a4e7d8d0d93593b4b7f005411abdf89fa17c30))
- **desktop:** 🐛 fix title bar repaint and devtools dark mode ([10a5299](https://github.com/115jon/ralph-meet/commit/10a52994991f86d8d12dff7b54f33784371c740f))
- **desktop:** 🐛 fix WebSocket connectivity, fonts, auth, and settings crashes ([e197648](https://github.com/115jon/ralph-meet/commit/e1976480ff8d0d77aa58528da8e401e60d48183f))
- **desktop:** 🐛 resolve tauri plugin build and ui layout failures ([6ace30e](https://github.com/115jon/ralph-meet/commit/6ace30ed7e2316f10e5c3d360675db2a6ff8f7b6))
- **desktop:** 🐛 resolve video seeking and tauri production origins ([e9fa832](https://github.com/115jon/ralph-meet/commit/e9fa832cc21e80ba885699575efdc2e0043e4aa0))
- **desktop:** 🐛 revert close-to-tray — blocked by CEF runtime ([ab59cfe](https://github.com/115jon/ralph-meet/commit/ab59cfedfd61468025ea90cf058e2f4abc2b1efc))
- **desktop:** expose full audio device list in the picker ([f8fd46e](https://github.com/115jon/ralph-meet/commit/f8fd46e9d329ab37c430a6a756b9b58d3d35f330))
- **desktop:** register ralphmeet:// deep link scheme during dev ([57b1df5](https://github.com/115jon/ralph-meet/commit/57b1df591c0506ba6065b137012bbd9954a9d661))
- **desktop:** resolve CORS and deep-link auth issues for local development ([833ea79](https://github.com/115jon/ralph-meet/commit/833ea79ebb352ce1725df42f6233aef1b10a7519))
- **do:** 🐛 add replay buffers to channel/server/user broadcasts ([4056247](https://github.com/115jon/ralph-meet/commit/4056247f9861ef84ec5c9c971c3706451d8d184c))
- **embeds:** :bug: proxy x video media playback ([63120b6](https://github.com/115jon/ralph-meet/commit/63120b6ec2f7151806ce5dfd3b56ab85df671c77))
- **embeds:** :bug: remove sandbox from YouTube and TikTok iframes ([e743d31](https://github.com/115jon/ralph-meet/commit/e743d3148f0e487aab9e47e479bd45b1797fbf51))
- **embeds:** :bug: render YouTube Shorts in portrait aspect ratio ([5363faf](https://github.com/115jon/ralph-meet/commit/5363fafc7fe81221e24ed3c0ac402c9e817dc23c))
- **embeds:** :bug: use custom video player for TikTok direct mode ([8d3825b](https://github.com/115jon/ralph-meet/commit/8d3825b223baeebea8c102a95060d97c3dca6ed0))
- **embeds:** 🐛 dedupe x videos across metadata sources ([1e9185d](https://github.com/115jon/ralph-meet/commit/1e9185d9b7a331a9aee8ec7961507696e3b1471e))
- **embeds:** 🐛 detect youtube portrait dimensions ([94c50a6](https://github.com/115jon/ralph-meet/commit/94c50a6a554b2829336be857314659beab64a568))
- **embeds:** 🐛 fix embed size when inline-block shrink-wraps ([5aabc4b](https://github.com/115jon/ralph-meet/commit/5aabc4be64e6ab3500a73c71bd5f4105b8889956))
- **embeds:** 🐛 match X gif behavior and alt text ([a60416d](https://github.com/115jon/ralph-meet/commit/a60416dbddc67acc6c13d801b419a5a684d3d92d))
- **embeds:** 🐛 render complete X media embeds ([13eba26](https://github.com/115jon/ralph-meet/commit/13eba265bc7c465f31d51c9ed56c5602fbf1e66b))
- **embeds:** 🐛 render mixed x media grids correctly ([fda8b1b](https://github.com/115jon/ralph-meet/commit/fda8b1be48c7d4f0e8fc3025312ecb316b97952c))
- **embeds:** 🐛 use shared media viewer for X embeds ([05e2235](https://github.com/115jon/ralph-meet/commit/05e2235b202df19cde7d77b18201d22801b4b65a))
- **gateway:** 🐛 fix voice channel dropping on server switch & duplicate logs ([cf3a5a8](https://github.com/115jon/ralph-meet/commit/cf3a5a81cd255572323700cbb0ba6bcefa5974ea))
- **gateway:** await notification promise on dispatch ([df9c61e](https://github.com/115jon/ralph-meet/commit/df9c61ed11e7fc2a1fcfd657b40913a4ed0c897a))
- **gif-picker:** :bug: isolate stickers and gifs in favorites and media type search ([7a1ac88](https://github.com/115jon/ralph-meet/commit/7a1ac8816abf7767e483c6a428eec666cdfdbff5))
- **gifs:** 🐛 match sent x gif favorite identities ([ac62ebd](https://github.com/115jon/ralph-meet/commit/ac62ebdcb69813a8ba3c403e3c3adcffeb45af93))
- **gifs:** 🐛 preserve favorite state on sent gifs ([9a7b34c](https://github.com/115jon/ralph-meet/commit/9a7b34c641b85ed5c61575bcb66a91e9d7064c4e))
- **gui:** 💄 correct mobile sidebar stacking over voice header ([542897f](https://github.com/115jon/ralph-meet/commit/542897f856e84d658ab66a62180a3e4be0156407))
- **hooks:** 🐛 resolve strict mode React compiler/hooks errors ([721d837](https://github.com/115jon/ralph-meet/commit/721d83792f5d8be991e7e25b17348d18167730a1))
- **media:** 🐛 handle animated gif media in viewer ([65ec591](https://github.com/115jon/ralph-meet/commit/65ec5912ce000da8edd80cdd5465992bcd51afd7))
- **meeting-room:** 🐛 wrap presence update D1 write with ctx.waitUntil ([123b1d1](https://github.com/115jon/ralph-meet/commit/123b1d12f0d06b1f48dc5fe7424c3ec6e27408ac))
- **mobile:** add core:window:allow-close capability for back button exit ([7b4116b](https://github.com/115jon/ralph-meet/commit/7b4116b21681bf033c5c586a639658df274009d5))
- **mobile:** gracefully exit the app or navigate browser back when back button reaches base layer ([c70ddaa](https://github.com/115jon/ralph-meet/commit/c70ddaa6300aa4fdc0ddc96fc363e0b63850af7a))
- **mobile:** pre-load API chunks in useBackButton to fix execution latency when exiting app ([0347a3f](https://github.com/115jon/ralph-meet/commit/0347a3fcb1982bd2d89d350e11afa57e1906d84d))
- **mobile:** remove ?url modifier from splash logo to fix vite MIME resolve errors ([8cb268c](https://github.com/115jon/ralph-meet/commit/8cb268c618dfb4c8139674f9a498fcb5db4387c2))
- **mobile:** remove legacy CloseRequested intercept that conflicts with tauri v2 back handlers ([d6eb7ba](https://github.com/115jon/ralph-meet/commit/d6eb7ba5c548b9f5318a4f515e021cd60e990b48))
- **mobile:** replace tauri-plugin-process with native app.exit(0) command via invoke ([5f194d0](https://github.com/115jon/ralph-meet/commit/5f194d009ee7941213709060282b8d0b89bfcf79))
- **mobile:** replace unsupported window.close() with tauri-plugin-process exit(0) ([a17d61e](https://github.com/115jon/ralph-meet/commit/a17d61e4ee9bc63ff3723feefaa8bbb5c7f01db0))
- **mobile:** resolve react hook rendering order and add back handler to bottom sheet ([aa5a775](https://github.com/115jon/ralph-meet/commit/aa5a775e303b528a81fa6457aaeee3209de066e2))
- **mobile:** robust back-button handling for sidebars and popovers ([f646d38](https://github.com/115jon/ralph-meet/commit/f646d38a36363c56ca14c53d9e141350b46f4461))
- **native-share:** 🐛 align safe hook capture with OBS ([ea27734](https://github.com/115jon/ralph-meet/commit/ea27734ead875119c43170dbf0eae5ceee95c9dd))
- **native-share:** 🐛 fix preview loopback and hook disabled in production ([3de5ac0](https://github.com/115jon/ralph-meet/commit/3de5ac07d2108f9851a284dfc9847889fa2262a3))
- **native-share:** 🐛 wire loopback commands into Tauri and fix hook defaults ([4852981](https://github.com/115jon/ralph-meet/commit/48529817ef6489b7734308bd41f4f9f63508ad52))
- **notifications:** 🐛 fix DM badge counts, pill indicators, and persistence ([b7e525a](https://github.com/115jon/ralph-meet/commit/b7e525ae4349747b69cacf71cf7e183527400736))
- **notifications:** 🐛 resolve DM unread counts not updating or persisting ([44efae7](https://github.com/115jon/ralph-meet/commit/44efae7c02f5d6536c8cb739f2a4ad9262802680))
- only transfer pending sessions when participant_id matches (actual reconnect). For clerk_user_id-only matches (fresh join), clean up the dead SFU sessions instead. ([57edb4b](https://github.com/115jon/ralph-meet/commit/57edb4b0237778d36f894b96097fc9f717d7d5af))
- **profile:** :bug: avoid guest fallback for oauth users ([c7c8ca1](https://github.com/115jon/ralph-meet/commit/c7c8ca1e83cb2f6c6e0d771a59ef28b0818a0867))
- refactor svg strings to react components ([056074b](https://github.com/115jon/ralph-meet/commit/056074be1364fe2dc8ebced0533fbe7cd3902405))
- remove dangerouslySetInnerHTML security warnings ([2caa834](https://github.com/115jon/ralph-meet/commit/2caa834e839bdbbd0da8f251ba914a40989313a9))
- **rtc:** 🐛 fix black screen in screen share and hardware encoder deadlock ([de67300](https://github.com/115jon/ralph-meet/commit/de673003919ed1cf484e9410483c1f53e9c3f696))
- **rtc:** 🐛 proactively unpublish and detach all local tracks gracefully before track stop ([fe279b7](https://github.com/115jon/ralph-meet/commit/fe279b7d831e84849827f1c5e80db7bfbf932b38))
- **runtime:** 🔧 alias use-sync-external-store to React shim, add 404 page ([6fa0842](https://github.com/115jon/ralph-meet/commit/6fa084275e9c5b13904910fc869b1b57cff8893c))
- **security:** 🧹 fully clean up state when user is banned/kicked ([a39a3d1](https://github.com/115jon/ralph-meet/commit/a39a3d1fb92ebd87f93e9f424000bf062af502c9))
- **security:** 🚨 handle self-ban: kick from voice, remove server, navigate away ([7dcbcec](https://github.com/115jon/ralph-meet/commit/7dcbcec58c6f3c3415294840b91e2c12577c5aaa))
- **sfu:** 🐛 fix screen share pull failure and signal timeout leak ([d6bcd40](https://github.com/115jon/ralph-meet/commit/d6bcd4038a42eef07fdd79efb19700a10d4bcec7))
- **sidebar:** 🔒 gate channel/category management actions behind permissions ([815e537](https://github.com/115jon/ralph-meet/commit/815e537b057253a39dd89de6ee4bffb6d206d105))
- **soundboard:** 🐛 support larger custom audio playback ([b632012](https://github.com/115jon/ralph-meet/commit/b632012d99f7ebfa13a20fe1b8c1451523790d40))
- **ui:** 🐛 fix member list popover toggle and unmount crash ([0be9698](https://github.com/115jon/ralph-meet/commit/0be96988ba9c70dc004277a6fa797e346d15f492))
- **ui:** 🐛 fix portrait video fullscreen rendering in viewer ([1ae4681](https://github.com/115jon/ralph-meet/commit/1ae4681e07a1c4421f3b43e456930bdb31f12f59))
- **ui:** 🐛 fix scrollbar overflow past message list boundary ([b91078c](https://github.com/115jon/ralph-meet/commit/b91078ca5f1d1b89f1c8fa10c30561c88ee54a4a))
- **ui:** 🐛 fix trapped focus and escape key closing dialogs ([6e170a8](https://github.com/115jon/ralph-meet/commit/6e170a8894dacfdedae83d513182a8af85d2b547))
- **ui:** 🐛 move message-input spacing outside scroll container ([c1d1b70](https://github.com/115jon/ralph-meet/commit/c1d1b70806c0ac13ed571d402fcdc51d0d60e896))
- **ui:** 🐛 prevent tooltips from intercepting hover events ([b1d362b](https://github.com/115jon/ralph-meet/commit/b1d362bd0b6e1ed059b08cf598b527b99316be4c))
- **ui:** 💄 align overlay UI and add global escape key handlers ([59373a8](https://github.com/115jon/ralph-meet/commit/59373a80d4c52b95f44653a9c23b907d54790616))
- **ui:** 💄 enhance voice header legibility with dark gradients in cinema mode ([1649796](https://github.com/115jon/ralph-meet/commit/1649796d538eef91ad62d5b7129b5bb0745ff84e))
- **ui:** 💄 fix settings modal scrollbar overlapping close button ([f81e39f](https://github.com/115jon/ralph-meet/commit/f81e39fd87c0870920202376f5156bfafc088d67))
- **ui:** 💄 fix voice layout avatar sizing and consistency ([adcec65](https://github.com/115jon/ralph-meet/commit/adcec655fde37bd1916e1a0716cc3a3e97950524))
- **ui:** 💄 improve channel details discoverability and tab metadata ([2008862](https://github.com/115jon/ralph-meet/commit/20088625b7e048572ed91ff5c30df252cea0eec7))
- **ui:** 💄 refine voice grid avatar display and background styling ([e295124](https://github.com/115jon/ralph-meet/commit/e2951241aaff5c23034910b2dc9e84c0f0cd5f89))
- **ui:** 🔧 adapt media viewer toolbar for videos, fix scroll jitter ([c7b6639](https://github.com/115jon/ralph-meet/commit/c7b6639ec2d34bd2e72a9b057bd7c627093411ad))
- **ui:** correct Virtuoso scroll index calculations for jump-to-message ([6c55fa1](https://github.com/115jon/ralph-meet/commit/6c55fa1e878b244c80d126cf15a1998a42bb04f3))
- **ui:** do not render disconnected users as ringing ([f9836c2](https://github.com/115jon/ralph-meet/commit/f9836c2ccdf0bc74092a522f56abc49a88148cfe))
- **vite:** 🔧 pre-bundle use-sync-external-store for ESM compatibility ([6b3e86f](https://github.com/115jon/ralph-meet/commit/6b3e86f4082290cd07c2f045b7299e071900fe6d))
- **vite:** 🔧 use resolveId plugin for use-sync-external-store shim ([12af25a](https://github.com/115jon/ralph-meet/commit/12af25a86ec5dd5d4be7b78837e9c846b7c884d6))
- **voice-room:** 🐛 await handleVoiceIdentify and remove redundant heartbeat persist ([a22a39d](https://github.com/115jon/ralph-meet/commit/a22a39d90acd8c39bdba5ee08ccef9b1541f6d18))
- **voice:** :bug: handle addTransceiver failure by falling back to compatible RTP encodings ([39032f8](https://github.com/115jon/ralph-meet/commit/39032f86d862a540117e5a2d80fd9b98ac7a10da))
- **voice:** :bug: preserve sidebar presence on reconnect ([e4d0e2f](https://github.com/115jon/ralph-meet/commit/e4d0e2fa8d40fe0d1555045cc5bc8a4533692637))
- **voice:** :bug: rejoin voice on first click under StrictMode ([befff94](https://github.com/115jon/ralph-meet/commit/befff9449e2e0bdf3b3d0dcb5b34c1e6ce7c4671))
- **voice:** :bug: reset auto-join when switching channels ([7c19b09](https://github.com/115jon/ralph-meet/commit/7c19b0994bdb2a7df77e997df00f513060dbf2e5))
- **voice:** :bug: restore sidebar voice join ([d8a338a](https://github.com/115jon/ralph-meet/commit/d8a338af08557b07fa298f868d814df9ab475eec))
- **voice:** :bug: stabilize cloudflare realtime calls ([d3918a1](https://github.com/115jon/ralph-meet/commit/d3918a1523c77fa964edb6869613d07562117937))
- **voice:** :speaker: continue join after voice switch confirm ([7cd3b06](https://github.com/115jon/ralph-meet/commit/7cd3b06131c879a50b9a183d04b22ab28687edb0))
- **voice:** :speaker: leave and rejoin when switching channels ([7c03ed2](https://github.com/115jon/ralph-meet/commit/7c03ed2b0405077438e33e87a96915d033a55482))
- **voice:** ⚡️ eliminate publish delay on join and reload ([ae2b093](https://github.com/115jon/ralph-meet/commit/ae2b093d734fe86a0381055459bc307f9aa0656e))
- **voice:** ⚡️ zero-interruption voice reconnect via SFU session transfer ([0f9cc89](https://github.com/115jon/ralph-meet/commit/0f9cc895c931c906a08069ad7bdcec3d7b22581d))
- **voice:** 🐛 add cursor overlay to screen share + remove dead capture ref ([5750ed3](https://github.com/115jon/ralph-meet/commit/5750ed3404767cbe12a3686d6866727409e4c49f))
- **voice:** 🐛 await ICE connected state before sending TracksReady ([0969c16](https://github.com/115jon/ralph-meet/commit/0969c16a9a5fc30dbb017a522d62eb4c5bca3ae3))
- **voice:** 🐛 await tracks/close to prevent race with re-publish ([4933b80](https://github.com/115jon/ralph-meet/commit/4933b80ac8c3239ec02a975da6b8284fa5ee0571))
- **voice:** 🐛 delay pull for re-published tracks after quality change ([81b12f5](https://github.com/115jon/ralph-meet/commit/81b12f5ff69c21e8defa45cb1eeae50774169489))
- **voice:** 🐛 don't transfer dead SFU sessions on fresh join ([57edb4b](https://github.com/115jon/ralph-meet/commit/57edb4b0237778d36f894b96097fc9f717d7d5af))
- **voice:** 🐛 expose sfuInstance as reactive state to fix stuck Connecting status ([8835ae5](https://github.com/115jon/ralph-meet/commit/8835ae503adac262b4d65bcbfe461ab0f73e05ed))
- **voice:** 🐛 fix 1080p stream degrading to 451p for receivers ([37e51d8](https://github.com/115jon/ralph-meet/commit/37e51d8af3041d0882818c6f99222d3308762457))
- **voice:** 🐛 fix hibernation desync, SFU leaks, and voice reconnect ([16ad317](https://github.com/115jon/ralph-meet/commit/16ad31791b74b7f94d1d34867281f058b7e45a33))
- **voice:** 🐛 fix infinite render loops in settings and device swap ([48c361c](https://github.com/115jon/ralph-meet/commit/48c361ca6cdee2640b5313bac3765b379b3babf2))
- **voice:** 🐛 fix pull-side concurrency bugs and double-publish on initial connect ([498e472](https://github.com/115jon/ralph-meet/commit/498e4724be99d35d1a554d04c9c50b6c518b248b))
- **voice:** 🐛 fix screen share pull recovery and voice state desync ([c70377b](https://github.com/115jon/ralph-meet/commit/c70377b53f713053c0c76aaded55b3924547c4b1))
- **voice:** 🐛 fix screen share quality and restore thumbnails ([a348aff](https://github.com/115jon/ralph-meet/commit/a348aff6ce530f0313bc18202f04cf1792a127cb))
- **voice:** 🐛 fix screen share re-publish by reusing push session ([c777aa9](https://github.com/115jon/ralph-meet/commit/c777aa9401940472aa66a66893c3a9922fde26a4))
- **voice:** 🐛 fix screen share re-stream race condition ([244d1bc](https://github.com/115jon/ralph-meet/commit/244d1bce6859d655886c6be4174464fb9228d949))
- **voice:** 🐛 fix stream freeze when changing quality ([21e1755](https://github.com/115jon/ralph-meet/commit/21e1755d2f9fcb63a8ff2c2b447afdacaaf51e16))
- **voice:** 🐛 harden WebRTC edge cases for ICE failure and rapid screen toggle ([3354162](https://github.com/115jon/ralph-meet/commit/33541623c570ed382083e63373e2f2160f3e9411))
- **voice:** 🐛 hide stream volume without audio ([0930c2a](https://github.com/115jon/ralph-meet/commit/0930c2a17b5736484e228258fcdb79aaa5ff715e))
- **voice:** 🐛 ignore stale StopTracks payloads on fast republish ([aa2bde6](https://github.com/115jon/ralph-meet/commit/aa2bde67fdc7badb10d6abb9c078092e2e50e8e3))
- **voice:** 🐛 implement event-driven TracksReady signal ([c6cb73f](https://github.com/115jon/ralph-meet/commit/c6cb73ffc627e5d1cbd0085a5a42f775525bc9ca))
- **voice:** 🐛 keep stream video subscribed ([15fc12a](https://github.com/115jon/ralph-meet/commit/15fc12a8f6a0217f0339adb8c40b3da9a0941b8a))
- **voice:** 🐛 prefer freshest avatar source ([663eba6](https://github.com/115jon/ralph-meet/commit/663eba67c2e9d918c955c58b10b0d47b67f1fc4a))
- **voice:** 🐛 prevent audio peaking and improve mic quality ([e2baf5e](https://github.com/115jon/ralph-meet/commit/e2baf5e9a18a0520e8a982b038b2a4f39359a5c4))
- **voice:** 🐛 propagate display names through sfu ([15134b6](https://github.com/115jon/ralph-meet/commit/15134b6d06a773223abd319afb20180f2b0e6661))
- **voice:** 🐛 recreate MediaStream references to prevent video freezes ([c46f6c9](https://github.com/115jon/ralph-meet/commit/c46f6c9e97298850cba0ffabed9ad54e8b705764))
- **voice:** 🐛 recreate PeerConnections on session resume path ([ffbd9fd](https://github.com/115jon/ralph-meet/commit/ffbd9fdb5c3f766490cf700a8be1e9c108021eb6))
- **voice:** 🐛 refresh voice token on session resume ([2f2af87](https://github.com/115jon/ralph-meet/commit/2f2af878d427daa8813f1cce876f386c5d26a148))
- **voice:** 🐛 replace polling with push-based stats subscription ([47f51df](https://github.com/115jon/ralph-meet/commit/47f51df1b72ca285c2c338a7e6d027bbbc663984))
- **voice:** 🐛 resolve missing avatars and stale device selection in voice channels ([89a17dd](https://github.com/115jon/ralph-meet/commit/89a17dd5c5c98e62c3a28806150d6bf3c0096444))
- **voice:** 🐛 resolve permanent audio dropouts on screen share stop ([a7a02af](https://github.com/115jon/ralph-meet/commit/a7a02aff29a934fbb7b3836bb775eafc9feefaf9))
- **voice:** 🐛 resolve screen share black screen on restart ([bb1fd2e](https://github.com/115jon/ralph-meet/commit/bb1fd2eef3795fe909d484e7d8b2a1108b26dc9f))
- **voice:** 🐛 resolve voice reconnect loop and add 4006 fallback ([5928a2d](https://github.com/115jon/ralph-meet/commit/5928a2db9c28227b9f88d81e662d8437651e25b9))
- **voice:** 🐛 separate stream and user volume controls ([328683e](https://github.com/115jon/ralph-meet/commit/328683e4cd996030f234a6a0068425f6bbe4ca52))
- **voice:** 🐛 show all stream qualities and fix dashboard share button ([f516c12](https://github.com/115jon/ralph-meet/commit/f516c12816364643324895d150abd55ce3d6c53f))
- **voice:** 🐛 stop reusing transceivers after closing them on SFU ([90d6b84](https://github.com/115jon/ralph-meet/commit/90d6b8480bc5693a4cdc73232b4cf636279150a0))
- **voice:** 🔇 fix VAD gate reliability and gate debug logs behind DEV flag ([9c6e3f0](https://github.com/115jon/ralph-meet/commit/9c6e3f0c19076872301ce80f0e3d580521a4a950))
- **voice:** fix state staleness across pc recreations ([ffdf60b](https://github.com/115jon/ralph-meet/commit/ffdf60bf28b1290ff32d59bc7750e37ae2649dbc))
- **voice:** improve overnight stability and fix UI desyncs ([064cea9](https://github.com/115jon/ralph-meet/commit/064cea9a4400de4cc1cb37e53c1e6b4dcde3fc28))
- **voice:** recover from SFU internal errors during track negotiation ([e9f5be5](https://github.com/115jon/ralph-meet/commit/e9f5be5972f76a80ec57403f15d438022b24a113))
- **webrtc:** :bug: fix one-way audio after hot reload ([c000ddf](https://github.com/115jon/ralph-meet/commit/c000ddfbed3e53c7dadf58b2c1fb110db2eb918a))
- **webrtc:** 🐛 resolve metrics permanently stuck on loading and improve signal UI ([bbd881f](https://github.com/115jon/ralph-meet/commit/bbd881fe67371a5fb51e75f2a5f17ba749c93473))
- **wordle:** 🐛 load current NYT puzzle ([915f0bd](https://github.com/115jon/ralph-meet/commit/915f0bd9b91013513923e4d091d46c168cd11836))
- **worker:** 🐛 fix alarm error handling and normalize log prefixes to [ChatGW] ([3374654](https://github.com/115jon/ralph-meet/commit/337465433de67233a1ff15f8635034db478bbe9d))
- **ws:** 🐛 simplify heartbeat auto-response pattern for proper hibernation ([878d010](https://github.com/115jon/ralph-meet/commit/878d01063ad43ca7266aeb0c0d2d9a1fa0441815))

### Performance Improvements

- **chat:** :zap: coalesce bootstrap loading ([bac8b24](https://github.com/115jon/ralph-meet/commit/bac8b244ad2bf49a29d73c01249cf670b9617803))
- **chat:** :zap: lazy load remaining screen share modals ([909bcbc](https://github.com/115jon/ralph-meet/commit/909bcbcca1d3cfbd030d3f86574d4c3061f668be))
- **chat:** :zap: lazy load screen share pickers ([fb5a441](https://github.com/115jon/ralph-meet/commit/fb5a441e5f8b40eca5a31d999866ffd18b7605b5))
- **chat:** :zap: lazy load user panel popovers ([63b4c5c](https://github.com/115jon/ralph-meet/commit/63b4c5cf250954cff7c64b05f0c8eb8f4b5af674))
- **chat:** :zap: lazy load user settings modal ([280aeb4](https://github.com/115jon/ralph-meet/commit/280aeb4d89879fbaaacc241de12b431a484a9077))
- **chat:** :zap: lazy load voice confirmation modals ([60b17f4](https://github.com/115jon/ralph-meet/commit/60b17f44689c8556e0825b74c6d47328e410396e))
- **chat:** :zap: lazy load voice dashboard ([b73b9f6](https://github.com/115jon/ralph-meet/commit/b73b9f65f0e3a0a180b450c2447a864e993dbccb))
- **chat:** ⚡️ cache messages across channel switches ([2bb0723](https://github.com/115jon/ralph-meet/commit/2bb07237d7ba30b7df16b3219c52a3204116c6e9))
- **chat:** ⚡️ cache server navigation data ([f8f873c](https://github.com/115jon/ralph-meet/commit/f8f873cdb53335bb97491f0b7ed4460763a6ee3a))
- **chat:** ⚡️ cache Tenor GIF requests ([ca61b1e](https://github.com/115jon/ralph-meet/commit/ca61b1e490b5dc12ffe3453a8c1d70b2ee19c012))
- **chat:** ⚡️ convert remaining full-store subscribers to useShallow selectors ([bda7c71](https://github.com/115jon/ralph-meet/commit/bda7c71cb10745f83821d24399c5cca7fd05511f))
- **chat:** ⚡️ fix re-render storms from speaking state and full-store subscriptions ([80bcc10](https://github.com/115jon/ralph-meet/commit/80bcc1050b894f7e8be68126cfa6dfaa7b858fec))
- **chat:** ⚡️ keep played media mounted in virtual list ([7cafa9b](https://github.com/115jon/ralph-meet/commit/7cafa9b11e6bff148d4e87d95ca593fe07a03f92))
- **chat:** ⚡️ reduce gif send latency ([306a653](https://github.com/115jon/ralph-meet/commit/306a6535e3169d1fabae82dbe731ccd94b0cf295))
- **chat:** ⚡️ virtualize message list with react-virtuoso ([be95ced](https://github.com/115jon/ralph-meet/commit/be95ced38bbc1d07a056fc8ab2200bb43328a5b4))
- **desktop:** :zap: implement zero-overhead screen share pipeline with DX11 game-capture hook ([6575356](https://github.com/115jon/ralph-meet/commit/6575356401f68199aabc0d41d5e7780e72288415))
- **desktop:** :zap: streamline chat startup ([c813983](https://github.com/115jon/ralph-meet/commit/c813983d97613ec0db0f844be202e21ece05788e))
- **desktop:** ⚡️ eliminate IPC registry overhead and enable hw acceleration ([be2512e](https://github.com/115jon/ralph-meet/commit/be2512e4607684ae21b61369f775f2bfd56bb096))
- **do:** ⚡️ batch storage.put() calls with dirty-flag pattern ([a30fafd](https://github.com/115jon/ralph-meet/commit/a30fafd5c8eb20aadbe96087796219312c6933e9))
- **do:** ⚡️ cache Clerk profiles in KV with 5min TTL ([c433076](https://github.com/115jon/ralph-meet/commit/c433076c2f5f76c28f09bf48cf9eefc19980754f))
- **do:** ⚡️ debounce D1 writes in handlePresenceUpdate ([b910f05](https://github.com/115jon/ralph-meet/commit/b910f051fb25344a04d8893fe598d1cf178f78b6))
- **do:** ⚡️ split voiceChannelMembers into per-channel storage keys ([a081123](https://github.com/115jon/ralph-meet/commit/a0811235d9dc2825aa5075d0fde0caee227da8ca))
- **media:** ⚡️ use permissions.query() for fast mic/camera detection ([900f02f](https://github.com/115jon/ralph-meet/commit/900f02faa1c8bd71ad38ce8e50e961c58d397a18))
- **screen-share:** ⚡ replace native capture with CEF chromeMediaSource API ([1d960b0](https://github.com/115jon/ralph-meet/commit/1d960b0773380153a523b1acd9fe0bcf9e7274bb))
- **security:** 🔒 reduce TURN credential TTL from 24h to 1h ([08d10fa](https://github.com/115jon/ralph-meet/commit/08d10fa0e84a3d29c63ac95715b2040c276d315b))
- **voice-room:** ⚡️ add SFU retry logic and reduce voice token TTL ([9ecbef8](https://github.com/115jon/ralph-meet/commit/9ecbef8637f41f8aae785ce9dc4bbba0c7426884))
- **voice:** :zap: lazy load screen share modal ([ffd4ecc](https://github.com/115jon/ralph-meet/commit/ffd4ecc93f6887eae87cafea29785a607055980a))
- **voice:** :zap: lazy load stream context menu ([25231ea](https://github.com/115jon/ralph-meet/commit/25231eadda3eef28b9d1e6df192e45f46e0091da))
- **voice:** :zap: preserve screen share source metadata ([74feb44](https://github.com/115jon/ralph-meet/commit/74feb44ad1ed5498eaf4e7f79e2faf5177ba635a))
- **webrtc:** ⚡️ optimize connection and media flow latency ([92aed92](https://github.com/115jon/ralph-meet/commit/92aed92109542f19272bd5904ebc7a86c884132e))
- **worker:** ⚡️ hoist SSR handler and pre-compile rate limiter regexes ([31e1a11](https://github.com/115jon/ralph-meet/commit/31e1a11c2607ed2395c54b6f905380abd0def3df))

### Miscellaneous Chores

- **release:** bump to accurate semantic version 1.0.0 ([1563867](https://github.com/115jon/ralph-meet/commit/1563867df8f96ee51775a067a78073b25ba1fcba))

### Code Refactoring

- **api:** ♻️ flatten api responses and completely replace raw fetch calls ([a93a52e](https://github.com/115jon/ralph-meet/commit/a93a52e03fcaf3119c17c4e659dcb3a42588d5dc))

## Changelog
