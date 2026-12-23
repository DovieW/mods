// Small click-through Wayland strips. No display-sized buffer, GUI startup or
// image data. The clipboard event queue runs independently of the fade.
use anyhow::{ensure, Result};
use serde_json::Value;
use std::{fs, io::Write, os::fd::AsFd, path::Path, thread, time::Duration};
use wayland_client::{
    delegate_noop,
    globals::{registry_queue_init, GlobalListContents},
    protocol::{
        wl_buffer,
        wl_compositor::WlCompositor,
        wl_output::WlOutput,
        wl_region,
        wl_registry::WlRegistry,
        wl_shm::{Format, WlShm},
        wl_shm_pool,
        wl_surface::WlSurface,
    },
    Connection, Dispatch, Proxy, QueueHandle,
};
use wayland_protocols::xdg::xdg_output::zv1::client::{
    zxdg_output_manager_v1::ZxdgOutputManagerV1 as Outputs,
    zxdg_output_v1::{self as output, ZxdgOutputV1 as Logical},
};
use wayland_protocols_wlr::layer_shell::v1::client::{
    zwlr_layer_shell_v1::{Layer, ZwlrLayerShellV1 as Shell},
    zwlr_layer_surface_v1::{self as layer, Anchor, ZwlrLayerSurfaceV1 as Panel},
};

#[derive(Default)]
struct Display {
    name: String,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}
#[derive(Default)]
struct State {
    screens: Vec<Display>,
    configured: usize,
    closed: bool,
}
impl Dispatch<WlRegistry, GlobalListContents> for State {
    fn event(
        _: &mut Self,
        _: &WlRegistry,
        _: wayland_client::protocol::wl_registry::Event,
        _: &GlobalListContents,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}
delegate_noop!(State: ignore WlCompositor);
delegate_noop!(State: ignore WlOutput);
delegate_noop!(State: ignore WlShm);
delegate_noop!(State: ignore wl_shm_pool::WlShmPool);
delegate_noop!(State: ignore wl_buffer::WlBuffer);
delegate_noop!(State: ignore wl_region::WlRegion);
delegate_noop!(State: ignore WlSurface);
delegate_noop!(State: ignore Outputs);
delegate_noop!(State: ignore Shell);
impl Dispatch<Logical, usize> for State {
    fn event(
        s: &mut Self,
        _: &Logical,
        e: output::Event,
        i: &usize,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        let screen = &mut s.screens[*i];
        match e {
            output::Event::LogicalPosition { x, y } => {
                screen.x = x;
                screen.y = y;
            }
            output::Event::LogicalSize { width, height } => {
                screen.w = width;
                screen.h = height;
            }
            output::Event::Name { name } => screen.name = name,
            _ => {}
        }
    }
}
impl Dispatch<Panel, ()> for State {
    fn event(
        s: &mut Self,
        p: &Panel,
        e: layer::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match e {
            layer::Event::Configure { serial, .. } => {
                p.ack_configure(serial);
                s.configured += 1
            }
            layer::Event::Closed => s.closed = true,
            _ => {}
        }
    }
}
type Rect = [i32; 4];
struct Strip {
    rect: Rect,
    side: usize,
    offset: i32,
}
fn strips(screen: &Display, target: &str, edge: &str, depth: i32) -> Vec<Strip> {
    let (x, y, w, h) = (screen.x, screen.y, screen.w, screen.h);
    let [l, t, r, b] = if target == "all" || target.strip_prefix("screen ") == Some(&screen.name) {
        [x, y, x + w, y + h]
    } else if let Some(args) = target.strip_prefix("rect ") {
        let nums: Vec<_> = args
            .split_whitespace()
            .filter_map(|n| n.parse::<i32>().ok())
            .collect();
        let [a, b, c, d] = nums[..] else {
            return vec![];
        };
        if c <= 0 || d <= 0 || nums.iter().any(|n| n.unsigned_abs() > 65536) {
            return vec![];
        }
        [a, b, a + c, b + d]
    } else {
        return vec![];
    };
    let sw = depth.min((r - l + 1) / 2);
    let sh = depth.min((b - t + 1) / 2);
    [
        ("top", [l, t, r, t + sh]),
        ("bottom", [l, b - sh, r, b]),
        ("left", [l, t, l + sw, b]),
        ("right", [r - sw, t, r, b]),
    ]
    .into_iter()
    .enumerate()
    .filter_map(|(side, (name, [a, c, d, e]))| {
        if edge != "all" && edge != name {
            return None;
        }
        let (left, top, right, bottom) = (a.max(x), c.max(y), d.min(x + w), e.min(y + h));
        let offset = [top - c, e - bottom, left - a, d - right][side];
        (left < right && top < bottom).then_some(Strip {
            rect: [left - x, top - y, right - left, bottom - top],
            side,
            offset,
        })
    })
    .collect()
}
pub struct Style {
    color: u32,
    depth: i32,
    edge: String,
    duration: u64,
    reduced: bool,
    pub extras: bool,
}
pub fn style(file: &Path) -> Option<Style> {
    let data: Value = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    if data["style"] != "glow" {
        return None;
    }
    let row = &data["styles"]["glow"];
    let rgb = row["color"].as_str()?.strip_prefix('#')?;
    if rgb.len() != 6 {
        return None;
    }
    Some(Style {
        color: u32::from_str_radix(rgb, 16).ok()?,
        depth: row["thickness"].as_i64()?.clamp(2, 24) as i32 * 2,
        edge: row["edge"].as_str()?.into(),
        duration: row["duration"].as_u64()?.clamp(100, 2000),
        reduced: data["reduced"] == true,
        extras: row["sound"] == true || row["notification"] == true,
    })
}
fn pixels(strip: &Strip, style: &Style, opacity: f32) -> Vec<u8> {
    let [_, _, w, h] = strip.rect;
    let mut bytes = Vec::with_capacity((w * h * 4) as usize);
    let gradient: Vec<_> = (0..style.depth)
        .map(|n| {
            let a = 255.0 * opacity * (1.0 - (n as f32 + 0.5) / style.depth as f32).powf(1.65);
            let channel = |shift: u32| ((style.color >> shift & 255) as f32 * a / 255.0) as u32;
            ((a as u32) << 24 | channel(16) << 16 | channel(8) << 8 | channel(0)).to_ne_bytes()
        })
        .collect();
    for y in 0..h {
        for x in 0..w {
            let index = strip.offset + [y, h - y - 1, x, w - x - 1][strip.side];
            bytes.extend_from_slice(&gradient[index as usize]);
        }
    }
    bytes
}
pub fn show(style: Style, target: &str) -> Result<()> {
    let conn = Connection::connect_to_env()?;
    let (globals, mut queue) = registry_queue_init::<State>(&conn)?;
    let q = &queue.handle();
    let compositor: WlCompositor = globals.bind(q, 1..=4, ())?;
    let shm: WlShm = globals.bind(q, 1..=1, ())?;
    let shell: Shell = globals.bind(q, 1..=1, ())?;
    let outputs: Outputs = globals.bind(q, 2..=3, ())?;
    let mut state = State::default();
    let mut monitors = vec![];
    for g in globals.contents().clone_list() {
        if g.interface == WlOutput::interface().name {
            let output = globals
                .registry()
                .bind::<WlOutput, _, _>(g.name, g.version.min(3), q, ());
            let logical = outputs.get_xdg_output(&output, q, state.screens.len());
            monitors.push((output, logical));
            state.screens.push(Display::default());
        }
    }
    queue.roundtrip(&mut state)?;
    let mut layers = vec![];
    for ((monitor, _), screen) in monitors.iter().zip(&state.screens) {
        for strip in strips(screen, target, &style.edge, style.depth) {
            let [x, y, w, h] = strip.rect;
            ensure!(w <= 32768 && h <= 32768);
            let surface = compositor.create_surface(q, ());
            let input = compositor.create_region(q, ());
            surface.set_input_region(Some(&input));
            input.destroy();
            let panel = shell.get_layer_surface(
                &surface,
                Some(monitor),
                Layer::Overlay,
                "mods-screenshot-feedback".into(),
                q,
                (),
            );
            panel.set_anchor(Anchor::Top | Anchor::Left);
            panel.set_exclusive_zone(-1);
            panel.set_margin(y, 0, 0, x);
            panel.set_size(w as u32, h as u32);
            surface.commit();
            layers.push((surface, panel, strip));
        }
    }
    ensure!(!layers.is_empty());
    queue.roundtrip(&mut state)?;
    ensure!(state.configured >= layers.len() && !state.closed);
    let steps = if style.reduced { 1 } else { 8 };
    for step in 0..steps {
        let opacity = (1.0 - step as f32 / steps as f32).powi(2);
        for (surface, _, strip) in &layers {
            let [_, _, w, h] = strip.rect;
            let mut file = tempfile::tempfile()?;
            file.write_all(&pixels(strip, &style, opacity))?;
            let pool = shm.create_pool(file.as_fd(), w * h * 4, q, ());
            let buffer = pool.create_buffer(0, w, h, w * 4, Format::Argb8888, q, ());
            pool.destroy();
            surface.attach(Some(&buffer), 0, 0);
            surface.damage(0, 0, w, h);
            surface.commit();
            buffer.destroy();
        }
        conn.flush()?;
        let hold = if steps == 1 {
            style.duration
        } else if step == 0 {
            style.duration * 45 / 100
        } else {
            style.duration * 55 / 700
        };
        thread::sleep(Duration::from_millis(hold));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn edges_follow_rect_and_clip_without_a_seam() {
        let screen = Display {
            name: "top".into(),
            x: -100,
            y: -900,
            w: 1600,
            h: 900,
        };
        let result = strips(&screen, "rect 100 -100 400 300", "all", 10);
        assert_eq!(result.len(), 3);
        assert_eq!(result[0].rect, [200, 800, 400, 10]);
        assert_eq!(result[1].rect, [200, 800, 10, 100]);
        assert_eq!(result[2].rect, [590, 800, 10, 100]);
        assert!(strips(&screen, "screen missing", "all", 10).is_empty());
        assert!(strips(&screen, "rect 0 0 300 500", "all", 10).is_empty());
        assert_eq!(
            strips(&screen, "screen top", "right", 6)[0].rect,
            [1594, 0, 6, 900]
        );
        assert_eq!(strips(&screen, "all", "all", 12).len(), 4);
    }
}
