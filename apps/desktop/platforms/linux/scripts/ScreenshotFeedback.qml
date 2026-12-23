import QtQuick
import org.kde.layershell as LayerShell

Window {
    id: window
    readonly property bool cover: cue.style === "glow" || cue.style === "flash"
    readonly property bool isLabel: cue.style === "label"
    readonly property int horizontal: cue.corner.endsWith("left") ? LayerShell.Window.AnchorLeft : LayerShell.Window.AnchorRight
    readonly property int vertical: cue.corner.startsWith("top") ? LayerShell.Window.AnchorTop : LayerShell.Window.AnchorBottom
    readonly property int margin: 22
    width: cover ? Screen.width : (isLabel ? caption.implicitWidth + 38 : cue.size) + 2 * margin
    height: cover ? Screen.height : (isLabel ? caption.implicitHeight + 22 : cue.size) + 2 * margin
    visible: true
    color: "transparent"
    flags: Qt.FramelessWindowHint | Qt.WindowDoesNotAcceptFocus | Qt.WindowTransparentForInput
    LayerShell.Window.layer: LayerShell.Window.LayerOverlay
    LayerShell.Window.keyboardInteractivity: LayerShell.Window.KeyboardInteractivityNone
    LayerShell.Window.activateOnShow: false
    LayerShell.Window.exclusionZone: -1
    LayerShell.Window.scope: "mods-screenshot-feedback"
    LayerShell.Window.anchors: cover
        ? LayerShell.Window.AnchorLeft | LayerShell.Window.AnchorTop | LayerShell.Window.AnchorRight | LayerShell.Window.AnchorBottom
        : horizontal | vertical
    LayerShell.Window.wantsToBeOnActiveScreen: true

    Item {
        id: feedback
        anchors.fill: parent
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
            anchors.fill: parent
            anchors.margins: window.margin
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
