import QtQuick
import org.kde.layershell as LayerShell

Window {
    id: window
    readonly property bool cover: cue.style === "glow" || cue.style === "flash"
    readonly property bool isLabel: cue.style === "label"
    required property var area
    screen: Qt.application.screens.find(s => s.name === area.name) || Qt.application.screens[0]
    width: Screen.width
    height: Screen.height
    visible: true
    color: "transparent"
    flags: Qt.FramelessWindowHint | Qt.WindowDoesNotAcceptFocus | Qt.WindowTransparentForInput
    LayerShell.Window.layer: LayerShell.Window.LayerOverlay
    LayerShell.Window.keyboardInteractivity: LayerShell.Window.KeyboardInteractivityNone
    LayerShell.Window.activateOnShow: false
    LayerShell.Window.exclusionZone: -1
    LayerShell.Window.scope: "mods-screenshot-feedback"
    LayerShell.Window.anchors: LayerShell.Window.AnchorLeft | LayerShell.Window.AnchorTop | LayerShell.Window.AnchorRight | LayerShell.Window.AnchorBottom
    LayerShell.Window.wantsToBeOnActiveScreen: area.name === ""

    Item {
        id: feedback
        x: window.area.x
        y: window.area.y
        width: window.area.full ? window.width : window.area.w
        height: window.area.full ? window.height : window.area.h
        clip: true
        SequentialAnimation on opacity {
            running: !cue.reduced
            PauseAnimation { duration: Math.round(cue.duration * 0.45) }
            NumberAnimation { to: 0; duration: Math.round(cue.duration * 0.55); easing.type: Easing.OutQuad }
        }
        Rectangle {
            visible: cue.style === "flash"
            anchors.fill: parent
            color: cue.color
            opacity: cue.opacity / 100
        }
        Repeater {
            model: cue.style === "glow" ? ["top", "bottom", "left", "right"] : []
            Rectangle {
                required property string modelData
                readonly property bool side: modelData === "left" || modelData === "right"
                visible: cue.edge === "all" || cue.edge === modelData
                x: modelData === "right" ? feedback.width - width : 0
                y: modelData === "bottom" ? feedback.height - height : 0
                width: side ? cue.thickness * 2 : feedback.width
                height: side ? feedback.height : cue.thickness * 2
                rotation: modelData === "bottom" || modelData === "right" ? 180 : 0
                gradient: Gradient {
                    orientation: side ? Gradient.Horizontal : Gradient.Vertical
                    GradientStop { position: 0; color: cue.color }
                    GradientStop { position: 0.25; color: Qt.alpha(cue.color, 0.52) }
                    GradientStop { position: 1; color: Qt.alpha(cue.color, 0) }
                }
            }
        }
        Rectangle {
            visible: !window.cover
            readonly property real inset: Math.min(22, parent.width/10, parent.height/10)
            width: Math.min(parent.width - 2*inset, window.isLabel ? caption.implicitWidth + 38 : cue.size)
            height: Math.min(parent.height - 2*inset, window.isLabel ? caption.implicitHeight + 22 : cue.size)
            x: cue.corner.endsWith("left") ? inset : parent.width - inset - width
            y: cue.corner.startsWith("top") ? inset : parent.height - inset - height
            clip: true
            radius: window.isLabel ? 12 : width / 2
            color: "#F21B2330"
            border.width: 1
            border.color: Qt.alpha(cue.color, 0.52)
            Text {
                id: caption
                anchors.centerIn: parent
                text: !window.isLabel ? "✓" : (cue.detail === "short" ? "Done" : cue.message)
                font.pixelSize: window.isLabel ? cue.font : Math.round(cue.size * 0.62)
                font.weight: Font.DemiBold
                textFormat: Text.PlainText
                color: cue.color
            }
        }
    }
}
