pragma Singleton
import QtQuick

// Where a swipeable carousel stage is on screen right now (SocialEmbed), so
// the gestures around it can step aside from a touch that began on one: the
// message row's swipe to reply, the pager's pan between the drawer, the chat
// and the members. A stage registers itself while it can page (more than one
// picture) and unregisters when it goes; `covers()` asks for a point in
// window coordinates and reads each stage's geometry as it is now
// (mapToItem), so a list that scrolled, a delegate that moved or one that is
// hidden or gone never leaves a stale claim behind.
//
// A claim only declines: the stage's own DragHandler still has to take the
// touch, and holds it against the others (grabPermissions). Neither side
// relies on who passes its drag threshold first.
QtObject {
    id: claims

    // Items (stages), most recently added last. Each has `claimsTouch` (it
    // can page and is shown) and may name a `clipTo` item (the list showing
    // it), outside of which its pixels are not on screen.
    property var stages: []

    function add(stage) {
        if (stage && stages.indexOf(stage) < 0)
            stages = stages.concat([stage])
    }
    function remove(stage) {
        stages = stages.filter(s => s && s !== stage)
    }

    // True when the window point (x, y) lies on a stage that is paging.
    function covers(x, y) {
        for (const stage of stages) {
            // A destroyed stage reads as null (and one being destroyed may
            // throw): not a claim.
            try {
                if (!stage || !stage.claimsTouch)
                    continue
                const at = stage.mapFromItem(null, x, y)
                if (at.x < 0 || at.y < 0 || at.x > stage.width || at.y > stage.height)
                    continue
                const clip = stage.clipTo
                if (clip) {
                    const inList = clip.mapFromItem(null, x, y)
                    if (inList.x < 0 || inList.y < 0 || inList.x > clip.width || inList.y > clip.height)
                        continue
                }
                return true
            } catch (e) {
                continue
            }
        }
        return false
    }
}
