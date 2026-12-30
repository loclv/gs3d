import g3.engine;
import anime.character;
import g3.asset_web;

export fn g3_app_init(width: i32, height: i32) -> bool {
    guard g3::init(width, height, "Anime Character") else { return false; }
    anime::build();
    return true;
}
export fn g3_app_frame(dt: f32) { anime::update(); g3::frame(dt); }
export fn g3_app_shutdown() { g3::shutdown(); }
export fn anime_timescale() -> f32 { return anime::timescale(); }
export fn anime_paused() -> i32 { return if anime::paused() { 1 } else { 0 }; }
export fn anime_shadows() -> i32 { return if anime::shadows_on() { 1 } else { 0 }; }
export fn anime_pixel_ratio() -> f32 { return g3::pixel_ratio(); }
