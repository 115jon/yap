pragma Singleton
import QtQml

// Preview stand-in for yap-ui's Session (bridge.rs). Preview only.
QtObject {
    enum Phase { Boot, SignedOut, DeviceCode, Loading, Ready }

    property int phase: 4
    property string status: ""
    property string userCode: ""
    property string verificationUrl: ""

    function startSignIn() {
        userCode = "WDJB-MJHT"
        verificationUrl = "https://example.com/device"
        phase = 2
    }
    function cancelSignIn() {
        userCode = ""
        phase = 1
    }
}
