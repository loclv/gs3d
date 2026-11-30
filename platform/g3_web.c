/* The browser backend: WebGL2, through Emscripten.
 
   This is the same contract as g3_soft.c — one `g3p_draw_frame` per frame with
   the engine's sorted draw list — implemented by a single shader and one draw
   call per item. The fragment shader is the one g3_soft.c's `shade()` spells
   out in C, so a frame drawn on the GPU matches the reference rasterizer's.
 
   The program is built `--standalone`: Goose emits `goose_init` and the
   exported `g3_app_*` functions, and `g3_host_start` (below) is the C entry
   point the page calls. It builds the GL context and hands the loop to the
   page, which calls `g3_app_frame` from requestAnimationFrame; see
   web/shell.js.
 
   Input arrives from the page through the `g3_input_*` functions of
   platform/g3_input.c, which is shared with the other backend and exported to
   JavaScript by that file's Emscripten attribute. */

#ifdef G3_DUAL_RENDERER
#include "g3_webgl_rename.h"
#endif
#include "g3_abi.h"
#include "g3_input.h"

#include <GLES3/gl3.h>
#include <emscripten.h>
#include <emscripten/heap.h>
#include <emscripten/html5.h>

#include <ctype.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "g3.h"   /* the exported Goose functions: g3_app_init, g3_app_frame, ... */

/* Emscripten passes slice structs indirectly; JavaScript supplies scalar
   pointers and lengths through these bridges instead. */
static int g3_host_slice_ok(uint32_t ptr, int32_t len, uint32_t element_size) {
    return len >= 0 && (len == 0 || ptr != 0) &&
        (uint64_t)ptr + (uint64_t)len * element_size <= emscripten_get_heap_size();
}
EMSCRIPTEN_KEEPALIVE int32_t g3_host_material_shader_create(uint32_t hp, int32_t hn, uint32_t bp, int32_t bn, uint32_t tp, int32_t tn) {
    if (!g3_host_slice_ok(hp, hn, 1) || !g3_host_slice_ok(bp, bn, 1) || !g3_host_slice_ok(tp, tn, 1)) return -1;
    return g3_asset_material_shader_create((sl_u8){(uint8_t *)(uintptr_t)hp, hn}, (sl_u8){(uint8_t *)(uintptr_t)bp, bn}, (sl_u8){(uint8_t *)(uintptr_t)tp, tn});
}
EMSCRIPTEN_KEEPALIVE int32_t g3_host_raw_shader_create(uint32_t vp, int32_t vn, uint32_t fp, int32_t fn, int32_t glsl3) {
    if (!g3_host_slice_ok(vp, vn, 1) || !g3_host_slice_ok(fp, fn, 1)) return -1;
    return g3_asset_raw_shader_create((sl_u8){(uint8_t *)(uintptr_t)vp, vn}, (sl_u8){(uint8_t *)(uintptr_t)fp, fn}, glsl3);
}
EMSCRIPTEN_KEEPALIVE uint8_t g3_host_raw_shader_uniform(int32_t id, uint32_t np, int32_t nn, int32_t kind, uint32_t vp, int32_t vn) {
    if (!g3_host_slice_ok(np, nn, 1) || vp % 4 || !g3_host_slice_ok(vp, vn, sizeof(float))) return 0;
    return g3_asset_raw_shader_uniform(id, (sl_u8){(uint8_t *)(uintptr_t)np, nn}, kind, (sl_f32){(float *)(uintptr_t)vp, vn});
}
EMSCRIPTEN_KEEPALIVE uint8_t g3_host_raw_shader_uniform_texture(int32_t id, uint32_t np, int32_t nn, int32_t texture) {
    if (!g3_host_slice_ok(np, nn, 1)) return 0;
    return g3_asset_raw_shader_uniform_texture(id, (sl_u8){(uint8_t *)(uintptr_t)np, nn}, texture);
}
EMSCRIPTEN_KEEPALIVE uint8_t g3_host_render_target_read(int32_t id, int32_t x, int32_t y, int32_t width, int32_t height, uint32_t pixels, int32_t length) {
    if (!g3_host_slice_ok(pixels, length, 1)) return 0;
    return g3_asset_render_target_read(id, x, y, width, height, (sl_u8){(uint8_t *)(uintptr_t)pixels, length});
}
EMSCRIPTEN_KEEPALIVE int32_t g3_host_texture_f16(int32_t width, int32_t height, uint32_t pixels, int32_t length) {
    if (!g3_host_slice_ok(pixels, length, 1)) return -1;
    return g3_asset_texture_f16(width, height, (sl_u8){(uint8_t *)(uintptr_t)pixels, length});
}
EMSCRIPTEN_KEEPALIVE int32_t g3_host_texture_3d(int32_t width, int32_t height, int32_t depth, uint32_t pixels, int32_t length) {
    if (!g3_host_slice_ok(pixels, length, 1)) return -1;
    return g3_asset_texture_3d(width, height, depth, (sl_u8){(uint8_t *)(uintptr_t)pixels, length});
}
EMSCRIPTEN_KEEPALIVE int32_t g3_host_texture_3d_f16(int32_t width, int32_t height, int32_t depth, uint32_t pixels, int32_t length) {
    if (!g3_host_slice_ok(pixels, length, 1)) return -1;
    return g3_asset_texture_3d_f16(width, height, depth, (sl_u8){(uint8_t *)(uintptr_t)pixels, length});
}

/* JS needs a scalar-argument bridge for the Goose slice ABI. The generated
   g3_asset_mesh_update takes three {data,len} structs, so construct them here
   from pointers into WebAssembly memory. */
EMSCRIPTEN_KEEPALIVE uint8_t g3_host_mesh_update(int32_t id, uint32_t positions_ptr,
                                                 uint32_t normals_ptr, uint32_t tangents_ptr,
                                                 int32_t float_count) {
    if (id < 0 || !positions_ptr || !normals_ptr || !tangents_ptr || positions_ptr % 4 ||
        normals_ptr % 4 || tangents_ptr % 4 || float_count <= 0 || float_count % 3 ||
        float_count > INT32_MAX / (int32_t)sizeof(float)) return 0;
    const uint64_t bytes = (uint64_t)float_count * sizeof(float);
    const int32_t tangent_count = (float_count / 3) * 4;
    const uint64_t tangent_bytes = (uint64_t)tangent_count * sizeof(float);
    const uint64_t heap_size = emscripten_get_heap_size();
    if ((uint64_t)positions_ptr + bytes > heap_size || (uint64_t)normals_ptr + bytes > heap_size ||
        (uint64_t)tangents_ptr + tangent_bytes > heap_size) return 0;
    sl_f32 positions = { (float *)(uintptr_t)positions_ptr, float_count };
    sl_f32 normals = { (float *)(uintptr_t)normals_ptr, float_count };
    sl_f32 tangents = { (float *)(uintptr_t)tangents_ptr, tangent_count };
    return g3_asset_mesh_update(id, positions, normals, tangents);
}

EMSCRIPTEN_KEEPALIVE uint8_t g3_host_mesh_update_cpu(int32_t id, uint32_t positions_ptr,
                                                     uint32_t normals_ptr, uint32_t tangents_ptr,
                                                     int32_t float_count) {
    if (id < 0 || !positions_ptr || !normals_ptr || !tangents_ptr || positions_ptr % 4 ||
        normals_ptr % 4 || tangents_ptr % 4 || float_count <= 0 || float_count % 3 ||
        float_count > INT32_MAX / (int32_t)sizeof(float)) return 0;
    const uint64_t bytes = (uint64_t)float_count * sizeof(float);
    const int32_t tangent_count = (float_count / 3) * 4;
    const uint64_t tangent_bytes = (uint64_t)tangent_count * sizeof(float);
    const uint64_t heap_size = emscripten_get_heap_size();
    if ((uint64_t)positions_ptr + bytes > heap_size || (uint64_t)normals_ptr + bytes > heap_size ||
        (uint64_t)tangents_ptr + tangent_bytes > heap_size) return 0;
    sl_f32 positions = { (float *)(uintptr_t)positions_ptr, float_count };
    sl_f32 normals = { (float *)(uintptr_t)normals_ptr, float_count };
    sl_f32 tangents = { (float *)(uintptr_t)tangents_ptr, tangent_count };
    return g3_asset_mesh_update_cpu(id, positions, normals, tangents);
}

EMSCRIPTEN_KEEPALIVE int32_t g3_host_mesh_upload(uint32_t verts_ptr, int32_t float_count,
                                                 uint32_t indices_ptr, int32_t index_count) {
    if (!verts_ptr || !indices_ptr || verts_ptr % 4 || indices_ptr % 4 ||
        float_count <= 0 || float_count % 30 || index_count <= 0 || index_count % 3 ||
        float_count > INT32_MAX / (int32_t)sizeof(float) ||
        index_count > INT32_MAX / (int32_t)sizeof(uint32_t)) return -1;
    const uint64_t vert_bytes = (uint64_t)float_count * sizeof(float);
    const uint64_t idx_bytes = (uint64_t)index_count * sizeof(uint32_t);
    const uint64_t heap_size = emscripten_get_heap_size();
    if ((uint64_t)verts_ptr + vert_bytes > heap_size ||
        (uint64_t)indices_ptr + idx_bytes > heap_size) return -1;
    sl_f32 verts = { (float *)(uintptr_t)verts_ptr, float_count };
    sl_u32 indices = { (uint32_t *)(uintptr_t)indices_ptr, index_count };
    return g3_asset_mesh_upload(verts, indices);
}

typedef struct {
    GLuint vao, vbo, ebo;
    int instance_attributes_enabled;
    GLuint skin_vbo, joint_texture;
    GLuint morph_position_texture, morph_normal_texture, morph_tangent_texture, morph_weight_texture;
    GLsizei count, vertex_count;
    GLsizei joint_count;
    GLsizei morph_target_count;
} web_mesh;

/* Goose records are packed: DrawItem's 789-byte stride leaves three of
   every four matrix addresses unaligned. Emscripten's WebGL bridge indexes
   HEAPF32 with pointer >> 2, so passing those addresses directly truncates
   them. Copy through aligned float storage before every matrix upload. */
static void upload_matrix4(GLint location, GLsizei count, GLboolean transpose,
                           const void *packed) {
    float aligned[16 * 12];
    if (location < 0 || count < 1 || count > 12) return;
    memcpy(aligned, packed, (size_t)count * 16 * sizeof(float));
    glUniformMatrix4fv(location, count, transpose, aligned);
}

/* A material shader variant and its uniform locations. */
typedef struct {
    GLuint program;
    unsigned texture_mask;
    int fast_unlit;
    int no_fog;
    GLint texture_units[13];
    GLint mvp, view_proj, model, view, normal_matrix, color, params, eye, light_dir, light_color, ambient, fog, tex, textured;
    GLint light_count, light_mask, light_position[8], light_direction[8], light_color_extra[8], light_inner[8], light_attenuation[8];
    GLint env_sky, env_ground, view_direction, pbr, mr_tex, mr_textured;
    GLint normal_tex, normal_textured, normal_scale, occlusion_tex, occlusion_textured, occlusion_strength;
    GLint emissive, emissive_tex, emissive_textured;
    GLint specular, specular_tex, specular_textured, specular_color_tex, specular_color_textured;
    GLint clearcoat, material_environment;
    GLint clearcoat_tex, clearcoat_textured, clearcoat_roughness_tex, clearcoat_roughness_textured;
    GLint clearcoat_normal_tex, clearcoat_normal_textured, clearcoat_normal_scale;
    GLint sheen, sheen_color_tex, sheen_color_textured;
    GLint sheen_roughness_tex, sheen_roughness_textured;
    GLint anisotropy, anisotropy_tex, anisotropy_textured;
    GLint uv_transform[13], uv_rotation[13], uv_set[13];
    GLint env_map, env_map_enabled, env_map_intensity, env_map_max_lod, brdf_lut, srgb_output;
    GLint env_rotation;
    GLint shadow_map, shadow_matrix, shadow_params, shadow_resolution;
    GLint point_shadow_maps[2], point_shadow_matrices, point_shadow_indices[2], point_shadow_params[2];
    GLint spot_shadow_maps[2], spot_shadow_matrices[2], spot_shadow_indices[2], spot_shadow_params[2];
    GLint tone_map_inline, exposure_inline;
    GLint alpha_mode, alpha_cutoff;
    GLint double_sided;
    GLint skin_enabled, joint_palette, joint_count;
    GLint morph_enabled, morph_positions, morph_normals, morph_tangents, morph_weights, morph_target_count;
    GLint instanced;
    GLint user;         /* u_user[0]: thirty-two per-item floats for custom shaders */
    GLint lut, lut_enabled; /* sampler3D u_lut and its enable flag, custom shaders */
    int lut_unit;       /* texture unit reserved for u_lut, -1 when unused */
    int custom_id;      /* DrawItem.shader this variant serves, -1 standard */
} web_shader;

static EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx;
static web_shader shader;
static web_shader shader_cache[64];
static unsigned shader_cache_next;
/* Custom material fragment shader sources, defined with their g3p_ entry
   points below; select_material_shader reads them for lazy compiles. */
typedef struct { char *header, *body, *tail; } web_material_shader_source;
static web_material_shader_source material_shader_sources[64];

/* Raw shader programs (ShaderMaterial-style): DrawItem.shader values in
   [RAW_SHADER_BASE, RAW_SHADER_BASE+RAW_SHADER_MAX) index raw_programs.
   The user supplies complete GLSL ES 1.00 vertex/fragment sources plus a
   fixed set of named uniforms; the engine supplies the standard matrix and
   camera builtins and per-item transforms. */
#define RAW_SHADER_BASE 64
#define RAW_SHADER_MAX 64
#define RAW_MAX_UNIFORMS 32
#define RAW_MAX_NAME 64
#define RAW_MAX_COUNT 64

enum { RAW_T_FLOAT = 0, RAW_T_VEC2, RAW_T_VEC3, RAW_T_VEC4, RAW_T_MAT4, RAW_T_INT, RAW_T_SAMPLER };

typedef struct {
    char name[RAW_MAX_NAME];
    GLint location;      /* -1 until the program is built */
    int type, count;     /* count = array length, 1 for scalars */
    float *values;       /* count * components floats */
    int32_t texture;     /* samplers only */
    int unit;            /* samplers only, assigned at build */
} raw_uniform;

typedef struct {
    int active;
    int glsl3;           /* compile as GLSL ES 3.00 (three.js WebGL2 style) */
    char *vertex, *fragment;
    GLuint program;
    raw_uniform uniforms[RAW_MAX_UNIFORMS];
    int uniform_count;
    uint64_t generation, uploaded_generation;
    /* builtin uniform locations, -1 when the shader does not declare them */
    GLint u_model, u_model_view, u_projection, u_view, u_camera, u_normal_matrix;
    GLint u_tone_mode, u_exposure, u_output_srgb;
} raw_program;

static raw_program raw_programs[RAW_SHADER_MAX];
static raw_program *active_raw;
static const g3_view_state *raw_frame_view;
static int build_raw_program(raw_program *rp);
static void raw_upload_frame(raw_program *rp, const g3_draw_item *it);
static void raw_upload_uniforms(raw_program *rp);
static void draw_raw_item(const g3_draw_item *it, web_mesh *m);
static GLint fragment_texture_units;
static const char *material_samplers[13] = {
    "u_tex", "u_mr_tex", "u_normal_tex", "u_occlusion_tex", "u_emissive_tex",
    "u_specular_tex", "u_specular_color_tex", "u_clearcoat_tex",
    "u_clearcoat_roughness_tex", "u_clearcoat_normal_tex", "u_sheen_color_tex",
    "u_sheen_roughness_tex", "u_anisotropy_tex"
};

static int32_t surf_w = 1280, surf_h = 720;
static int32_t gpu_max_texture_size = 0;
#define G3_MAX_GPU_MORPH_TARGETS 64
#define G3_MAX_GPU_MORPH_BYTES (64ull * 1024ull * 1024ull)
static web_mesh *meshes;
static int32_t mesh_count, mesh_cap;
static GLuint instance_vbo;
static float *instance_data;
static size_t instance_capacity;
static int32_t instance_data_count;
static int instance_data_valid;
static size_t instance_gpu_capacity;
static int32_t scene_draw_calls;
static g3_draw_item cached_material_item;
static GLuint cached_material_program;
static int cached_material_valid;
#ifdef G3_BENCHMARK_TIMING
static double last_scene_draw_ms;
#endif
static GLuint *textures;
static int32_t *texture_widths, *texture_heights, *texture_is_hdr, *texture_is_3d;
static int32_t texture_count;
/* format: 0 = RGBA8, 1 = RGBA16F, 2 = RGBA32F (read back as float). */
typedef struct { int32_t id; GLuint fbo, depth; int mipmapped; int32_t format; } web_render_target;
static web_render_target *render_targets;
static int32_t render_target_count, render_target_cap;
typedef struct { GLuint program; GLint source; } web_custom_post_shader;
static web_custom_post_shader custom_post_shaders[64];
static GLuint custom_post_vertex, custom_post_vao;
static GLuint env_sampler;
static GLuint env_source_sampler;
static GLuint brdf_lut_texture;
static GLuint env_prefilter_program, env_prefilter_fbo, env_prefilter_texture, env_prefilter_vao;
static GLint env_prefilter_source, env_prefilter_roughness, env_prefilter_resolution;
static int env_prefilter_source_id = -1, env_prefilter_max_lod;
static int checked_gl;
static GLuint shadow_program, shadow_fbo, shadow_texture;
static GLuint point_shadow_textures[2];
static GLuint spot_shadow_textures[2];
static GLint shadow_light_matrix, shadow_model_matrix, shadow_instanced;
static GLint shadow_mask, shadow_cutoff, shadow_alpha, shadow_tex, shadow_textured;
static GLint shadow_skin_enabled, shadow_joint_palette, shadow_joint_count;
static GLint shadow_morph_enabled, shadow_morph_positions;
static GLint shadow_morph_weights, shadow_morph_target_count;
static GLint shadow_uv_transform, shadow_uv_rotation, shadow_uv_set;
static GLuint output_program, output_fbo, output_color, output_depth, output_vao;
static GLint output_sampler, output_tone_map, output_exposure, output_encode_srgb, output_fxaa, output_effect, output_size;
static int output_width, output_height;
static int output_is_hdr, float_color_buffer_supported, hdr_color_buffer_supported, tone_map_inline_frame;
static int output_srgb_inline_frame;
static int frame_fog_enabled;
static int shadow_map_size = 512;
static int allocated_shadow_size;

static const char *VERTEX_SRC =
    "#version 300 es\n"
    "layout(location = 0) in vec3 a_pos;\n"
    "layout(location = 1) in vec3 a_normal;\n"
    "layout(location = 2) in vec4 a_uv01;\n"
    "layout(location = 14) in vec4 a_uv23;\n"
    "layout(location = 15) in vec4 a_tangent;\n"
    "layout(location = 3) in vec4 a_joints0;\n"
    "layout(location = 4) in vec4 a_weights0;\n"
    "layout(location = 5) in vec4 a_joints1;\n"
    "layout(location = 6) in vec4 a_weights1;\n"
    "layout(location = 7) in vec4 a_color;\n"
    "layout(location = 8) in vec4 a_uv45;\n"
    "layout(location = 9) in vec4 a_uv67;\n"
    "layout(location = 11) in vec4 a_instance_model_row0;\n"
    "layout(location = 12) in vec4 a_instance_model_row1;\n"
    "layout(location = 13) in vec4 a_instance_model_row2;\n"
    "uniform mat4 u_mvp;\n"
    "uniform mat4 u_view_proj;\n"
    "uniform mat4 u_model;\n"
    "uniform mat4 u_view;\n"
    "uniform mat3 u_normal_matrix;\n"
    "uniform bool u_instanced;\n"
    "uniform bool u_skin_enabled;\n"
    "uniform sampler2D u_joint_palette;\n"
    "uniform int u_joint_count;\n"
    "uniform bool u_morph_enabled;\n"
    "uniform sampler2D u_morph_positions;\n"
    "uniform sampler2D u_morph_normals;\n"
    "uniform sampler2D u_morph_tangents;\n"
    "uniform sampler2D u_morph_weights;\n"
    "uniform int u_morph_target_count;\n"
    "out vec3 v_normal;\n"
    "out vec3 v_world;\n"
    "out vec3 v_obj_pos;\n"
    "out vec3 v_obj_normal;\n"
    "out mat3 v_view_normal_matrix;\n"
    "out vec2 v_uv;\n"
    "out vec2 v_uv1;\n"
    "out vec2 v_uv2;\n"
    "out vec2 v_uv3;\n"
    "out vec2 v_uv4;\n"
    "out vec2 v_uv5;\n"
    "out vec2 v_uv6;\n"
    "out vec2 v_uv7;\n"
    "out vec4 v_tangent;\n"
    "out vec4 v_color;\n"
    "mat4 joint_matrix(float joint) {\n"
    "    int index = clamp(int(joint + 0.5), 0, u_joint_count - 1);\n"
    "    return mat4(texelFetch(u_joint_palette, ivec2(0,index), 0), texelFetch(u_joint_palette, ivec2(1,index), 0),\n"
    "                texelFetch(u_joint_palette, ivec2(2,index), 0), texelFetch(u_joint_palette, ivec2(3,index), 0));\n"
    "}\n"
    "void main() {\n"
    "    mat4 instance_model = mat4(vec4(a_instance_model_row0.x,a_instance_model_row1.x,a_instance_model_row2.x,0.0),\n"
    "                             vec4(a_instance_model_row0.y,a_instance_model_row1.y,a_instance_model_row2.y,0.0),\n"
    "                             vec4(a_instance_model_row0.z,a_instance_model_row1.z,a_instance_model_row2.z,0.0),\n"
    "                             vec4(a_instance_model_row0.w,a_instance_model_row1.w,a_instance_model_row2.w,1.0));\n"
    "    mat4 model = u_instanced ? instance_model : u_model;\n"
    "    mat4 mvp = u_instanced ? u_view_proj * instance_model : u_mvp;\n"
    "    vec4 position = vec4(a_pos, 1.0); vec3 normal = a_normal; vec3 tangent = a_tangent.xyz;\n"
    "    if (u_morph_enabled) {\n"
    "        for (int target = 0; target < u_morph_target_count; target++) {\n"
    "            float weight = texelFetch(u_morph_weights, ivec2(target, 0), 0).r;\n"
    "            if (weight != 0.0) {\n"
    "                position.xyz += texelFetch(u_morph_positions, ivec2(gl_VertexID, target), 0).rgb * weight;\n"
    "                normal += texelFetch(u_morph_normals, ivec2(gl_VertexID, target), 0).rgb * weight;\n"
    "                tangent += texelFetch(u_morph_tangents, ivec2(gl_VertexID, target), 0).rgb * weight;\n"
    "            }\n"
    "        }\n"
    "    }\n"
    "    mat4 skin_matrix = mat4(1.0); float skin_total = 0.0;\n"
    "    if (u_skin_enabled && u_joint_count > 0) {\n"
    "        skin_matrix = mat4(0.0);\n"
    "        for (int i=0;i<4;i++) { float w=a_weights0[i]; if(w>0.0){skin_matrix+=joint_matrix(a_joints0[i])*w;skin_total+=w;} }\n"
    "        for (int i=0;i<4;i++) { float w=a_weights1[i]; if(w>0.0){skin_matrix+=joint_matrix(a_joints1[i])*w;skin_total+=w;} }\n"
    "        if(skin_total>0.0){position=(skin_matrix*position)/skin_total;normal=normalize(mat3(skin_matrix)*normal);}\n"
    "    }\n"
    "    vec4 world = model * position;\n"
    "    v_world = world.xyz;\n"
    "    v_uv = a_uv01.xy;\n"
    "    v_uv1 = a_uv01.zw;\n"
    "    v_uv2 = a_uv23.xy;\n"
    "    v_uv3 = a_uv23.zw;\n"
    "    v_uv4 = a_uv45.xy;\n"
    "    v_uv5 = a_uv45.zw;\n"
    "    v_uv6 = a_uv67.xy;\n"
    "    v_uv7 = a_uv67.zw;\n"
    "    v_color = a_color;\n"
    "    v_normal = u_instanced ? transpose(inverse(mat3(model))) * normal : u_normal_matrix * normal;\n""    v_obj_pos = a_pos;\n"
    "    v_obj_normal = a_normal;\n"
    "    v_view_normal_matrix = transpose(inverse(mat3(u_view * model)));\n"
    "    float model_sign = determinant(mat3(model)) < 0.0 ? -1.0 : 1.0;\n"
    "    if (u_skin_enabled && skin_total > 0.0) {\n"
    "        vec3 skinned_tangent = mat3(skin_matrix) * tangent; float tangent_length = length(skinned_tangent);\n"
    "        v_tangent = tangent_length > 1e-12 ? vec4(mat3(model) * (skinned_tangent / tangent_length), a_tangent.w * model_sign) : vec4(0.0);\n"
    "    } else { if (u_morph_enabled) { float tangent_length = length(tangent); tangent = tangent_length > 1e-12 ? tangent / tangent_length : vec3(0.0); } v_tangent = vec4(mat3(model) * tangent, a_tangent.w * model_sign); }\n"
    "    gl_Position = mvp * position;\n"
    "}\n";

/* Minimal vertex path for opaque, unlit meshes without skinning or morphs. */
static const char *UNLIT_VERTEX_SRC =
    "#version 300 es\n"
    "layout(location=0) in vec3 a_pos; layout(location=2) in vec4 a_uv01;\n"
    "layout(location=7) in vec4 a_color; layout(location=8) in vec4 a_uv45;\n"
    "layout(location=9) in vec4 a_uv67; layout(location=14) in vec4 a_uv23;\n"
    "layout(location=11) in vec4 a_instance_model_row0; layout(location=12) in vec4 a_instance_model_row1;\n"
    "layout(location=13) in vec4 a_instance_model_row2;\n"
    "uniform mat4 u_mvp; uniform mat4 u_view_proj; uniform mat4 u_model; uniform bool u_instanced;\n"
    "out vec3 v_world; out vec2 v_uv; out vec2 v_uv1; out vec2 v_uv2; out vec2 v_uv3;\n"
    "out vec2 v_uv4; out vec2 v_uv5; out vec2 v_uv6; out vec2 v_uv7; out vec4 v_color;\n"
    "void main(){mat4 im=mat4(vec4(a_instance_model_row0.x,a_instance_model_row1.x,a_instance_model_row2.x,0.0),"
    "vec4(a_instance_model_row0.y,a_instance_model_row1.y,a_instance_model_row2.y,0.0),"
    "vec4(a_instance_model_row0.z,a_instance_model_row1.z,a_instance_model_row2.z,0.0),"
    "vec4(a_instance_model_row0.w,a_instance_model_row1.w,a_instance_model_row2.w,1.0));"
    "mat4 model=u_instanced?im:u_model;vec4 p=vec4(a_pos,1.0);v_world=(model*p).xyz;"
    "v_uv=a_uv01.xy;v_uv1=a_uv01.zw;v_uv2=a_uv23.xy;v_uv3=a_uv23.zw;"
    "v_uv4=a_uv45.xy;v_uv5=a_uv45.zw;v_uv6=a_uv67.xy;v_uv7=a_uv67.zw;v_color=a_color;"
    "gl_Position=(u_instanced?u_view_proj*im:u_mvp)*p;}\n";

static const char *UNLIT_FRAGMENT_SRC =
    "#version 300 es\nprecision highp float;\n"
    "#ifndef G3_NO_FOG\nin vec3 v_world;\n#endif\n"
    "in vec2 v_uv;in vec2 v_uv1;in vec2 v_uv2;in vec2 v_uv3;"
    "in vec2 v_uv4;in vec2 v_uv5;in vec2 v_uv6;in vec2 v_uv7;in vec4 v_color;\n"
    "uniform sampler2D u_tex;uniform sampler2D u_emissive_tex;"
    "uniform vec4 u_color;uniform vec4 u_emissive;\n"
    "uniform vec4 u_uv_transform[13];uniform float u_uv_rotation[13];uniform int u_uv_set[13];"
    "uniform int u_alpha_mode;uniform float u_alpha_cutoff;\n"
    "#ifndef G3_NO_FOG\nuniform vec3 u_eye;uniform vec4 u_fog;\n#endif\n"
    "uniform int u_tone_map_inline;uniform float u_exposure_inline;uniform bool u_srgb_output;out vec4 out_color;\n"
    "vec2 material_uv(int slot){int s=u_uv_set[slot];vec2 c=s==7?v_uv7:s==6?v_uv6:s==5?v_uv5:s==4?v_uv4:s==3?v_uv3:s==2?v_uv2:s==1?v_uv1:v_uv;"
    "vec2 q=c*u_uv_transform[slot].zw;float a=cos(u_uv_rotation[slot]),b=sin(u_uv_rotation[slot]);"
    "return u_uv_transform[slot].xy+vec2(a*q.x-b*q.y,b*q.x+a*q.y);}\n"
    "vec3 tone_map_color(vec3 x,int m){x=max(x,vec3(0.0));if(m==1)return x/(vec3(1.0)+x);"
    "if(m==2)return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0);return x;}\n"
    "vec3 encode_srgb(vec3 c){vec3 lo=c*12.92;vec3 hi=1.055*pow(max(c,vec3(0.0)),vec3(1.0/2.4))-0.055;"
    "return mix(lo,hi,step(vec3(0.0031308),c));}\n"
    "void main(){vec4 texel=vec4(1.0);\n#ifdef G3_BASE_TEXTURE\n"
    "texel=texture(u_tex,material_uv(0));\n#endif\n"
    "float alpha=u_color.a*v_color.a*texel.a;if(u_alpha_mode==1&&alpha<u_alpha_cutoff)discard;"
    "vec3 col=u_color.rgb*v_color.rgb*texel.rgb;vec3 em=vec3(1.0);\n#ifdef G3_EMISSIVE_TEXTURE\n"
    "em=texture(u_emissive_tex,material_uv(4)).rgb;\n#endif\n"
    "col+=u_emissive.rgb*em;\n#ifndef G3_NO_FOG\n"
    "if(u_fog.a>0.0){float dist=length(u_eye-v_world);"
    "float fog=clamp(1.0-exp(-dist*u_fog.a),0.0,1.0);col=mix(col,u_fog.rgb,fog);}\n#endif\n"
    "if(u_tone_map_inline!=0)col=tone_map_color(col*u_exposure_inline,u_tone_map_inline);"
    "if(u_srgb_output)col=encode_srgb(col);out_color=vec4(col,u_alpha_mode>=2?alpha:1.0);}\n";

/* Keep this in step with shade() in g3_soft.c. */
static const char *FRAGMENT_SRC =
    "#version 300 es\n"
    "precision highp float;\n"
    "in vec3 v_normal;\n"
    "in vec3 v_world;\n"
    "in vec3 v_obj_pos;\n"
    "in vec3 v_obj_normal;\n"
    "in mat3 v_view_normal_matrix;\n"
    "in vec2 v_uv;\n"
    "in vec2 v_uv1;\n"
    "in vec2 v_uv2;\n"
    "in vec2 v_uv3;\n"
    "in vec2 v_uv4;\n"
    "in vec2 v_uv5;\n"
    "in vec2 v_uv6;\n"
    "in vec2 v_uv7;\n"
    "in vec4 v_tangent;\n"
    "in vec4 v_color;\n"
    "uniform sampler2D u_tex;\n"
    "uniform bool u_textured;\n"
    "uniform vec4 u_color;\n"
    "uniform vec4 u_params;\n"   /* x unlit, y specular strength, z shininess, w blended */
    "uniform vec4 u_pbr;\n"
    "uniform sampler2D u_mr_tex;\n"
    "uniform bool u_mr_textured;\n"
    "uniform sampler2D u_normal_tex;\n"
    "uniform bool u_normal_textured;\n"
    "uniform float u_normal_scale;\n"
    "uniform sampler2D u_occlusion_tex;\n"
    "uniform bool u_occlusion_textured;\n"
    "uniform float u_occlusion_strength;\n"
    "uniform vec4 u_emissive;\n"
    "uniform sampler2D u_emissive_tex;\n"
    "uniform bool u_emissive_textured;\n"
    "uniform vec4 u_specular;\n"
    "uniform vec4 u_clearcoat;\n"
    "uniform float u_material_environment;\n"
    "uniform sampler2D u_clearcoat_tex;\n"
    "uniform bool u_clearcoat_textured;\n"
    "uniform sampler2D u_clearcoat_roughness_tex;\n"
    "uniform bool u_clearcoat_roughness_textured;\n"
    "uniform sampler2D u_clearcoat_normal_tex;\n"
    "uniform bool u_clearcoat_normal_textured;\n"
    "uniform float u_clearcoat_normal_scale;\n"
    "uniform vec4 u_sheen;\n"
    "uniform sampler2D u_sheen_color_tex;\n"
    "uniform bool u_sheen_color_textured;\n"
    "uniform sampler2D u_sheen_roughness_tex;\n"
    "uniform bool u_sheen_roughness_textured;\n"
    "uniform vec4 u_anisotropy;\n"
    "uniform sampler2D u_anisotropy_tex;\n"
    "uniform bool u_anisotropy_textured;\n"
    "uniform sampler2D u_specular_tex;\n"
    "uniform bool u_specular_textured;\n"
    "uniform sampler2D u_specular_color_tex;\n"
    "uniform bool u_specular_color_textured;\n"
    "uniform vec4 u_uv_transform[13];\n"
    "uniform float u_uv_rotation[13];\n"
    "uniform int u_uv_set[13];\n"
    "uniform int u_alpha_mode;\n"
    "uniform float u_alpha_cutoff;\n"
    "uniform bool u_double_sided;\n"
    "uniform vec3 u_eye;\n"
    "uniform vec4 u_view_direction;\n"
    "uniform vec3 u_light_dir;\n"
    "uniform vec3 u_light_color;\n"
    "struct Light { vec4 position; vec4 direction; vec4 color; float inner; float attenuation; };\n"
    "uniform Light u_lights[8];\n"
    "uniform int u_light_count;\n"
    "uniform int u_light_mask;\n"
    "uniform vec4 u_env_sky;\n"
    "uniform vec4 u_env_ground;\n"
    "uniform sampler2D u_env_map;\n"
    "uniform bool u_env_map_enabled;\n"
    "uniform float u_env_map_intensity;\n"
    "uniform float u_env_map_max_lod;\n"
    "uniform vec2 u_env_rotation;\n"
    "uniform sampler2D u_brdf_lut;\n"
    "uniform sampler2D u_shadow_map;\n"
    "uniform mat4 u_shadow_matrix;\n"
    "uniform vec4 u_shadow_params;\n"
    "uniform float u_shadow_resolution;\n"
    "uniform highp samplerCubeShadow u_point_shadow_maps[2];\n"
    "uniform mat4 u_point_shadow_matrices[12];\n"
    "uniform int u_point_shadow_indices[2];\n"
    "uniform vec4 u_point_shadow_params[2];\n"
    "uniform highp sampler2DShadow u_spot_shadow_maps[2];\n"
    "uniform mat4 u_spot_shadow_matrices[2];\n"
    "uniform int u_spot_shadow_indices[2];\n"
    "uniform vec4 u_spot_shadow_params[2];\n"
    "uniform mat4 u_view;\n"
    "uniform vec4 u_ambient;\n"
    "uniform vec4 u_fog;\n"
    "uniform int u_tone_map_inline;\n"
    "uniform float u_exposure_inline;\n"
    "uniform bool u_srgb_output;\n"
    "out vec4 out_color;\n"
    "vec2 material_uv(int slot) { int set=u_uv_set[slot]; vec2 coord=set==7?v_uv7:set==6?v_uv6:set==5?v_uv5:set==4?v_uv4:set==3?v_uv3:set==2?v_uv2:set==1?v_uv1:v_uv; vec2 scaled=coord*u_uv_transform[slot].zw; float c=cos(u_uv_rotation[slot]), s=sin(u_uv_rotation[slot]); return u_uv_transform[slot].xy+vec2(c*scaled.x-s*scaled.y,s*scaled.x+c*scaled.y); }\n"
    "vec2 environment_uv(vec3 d) { d=vec3(d.x*u_env_rotation.x+d.z*u_env_rotation.y,d.y,-d.x*u_env_rotation.y+d.z*u_env_rotation.x); return vec2(atan(d.z,d.x)/6.28318530718+0.5,acos(clamp(d.y,-1.0,1.0))/3.14159265359); }\n"
    "float dielectric_f0(float ior) { float ratio=(clamp(ior,1.0,2.333)-1.0)/(clamp(ior,1.0,2.333)+1.0); return ratio*ratio; }\n"
    "vec3 tone_map_color(vec3 x,int mode) { x=max(x,vec3(0.0)); if(mode==1) return x/(vec3(1.0)+x); if(mode==2) return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0); return x; }\n"
    "vec3 encode_srgb(vec3 c) { vec3 lo=c*12.92; vec3 hi=1.055*pow(max(c,vec3(0.0)),vec3(1.0/2.4))-0.055; return mix(lo,hi,step(vec3(0.0031308),c)); }\n"
    "float point_shadow_lookup(int s, vec3 ray, float refz) { if (s == 0) return texture(u_point_shadow_maps[0], vec4(ray, refz)); return texture(u_point_shadow_maps[1], vec4(ray, refz)); }\n"
    "float spot_shadow_lookup(int s, vec3 uvz) { if (s == 0) return texture(u_spot_shadow_maps[0], uvz); return texture(u_spot_shadow_maps[1], uvz); }\n"
    "vec3 pbr_light(vec3 n, vec3 v, vec3 l, vec3 base, float metal, float rough, float ior, float specular_strength, vec3 specular_color) {\n"
    "    float nl = max(dot(n,l), 0.0), nv = max(dot(n,v), 0.0);\n"
    "    vec3 sum = l + v; float len = length(sum);\n"
    "    if (nl <= 0.0 || nv <= 0.0 || len <= 1e-12) return vec3(0.0);\n"
    "    vec3 h = sum / len; float nh = max(dot(n,h), 0.0), vh = max(dot(v,h), 0.0);\n"
    "    rough = clamp(rough, 0.045, 1.0); float alpha = rough*rough, a2 = alpha*alpha;\n"
    "    float denom = nh*nh*(a2-1.0)+1.0; float d = a2 / (3.14159265359*denom*denom);\n"
    "    float gv = nl*sqrt(nv*nv*(1.0-a2)+a2), gl = nv*sqrt(nl*nl*(1.0-a2)+a2);\n"
    "    float vis = 0.5/max(gv+gl, 1e-6); metal = clamp(metal, 0.0, 1.0);\n"
    "    vec3 dielectric = clamp(vec3(dielectric_f0(ior))*specular_color,0.0,1.0);\n"
    "    vec3 f0 = mix(dielectric, base, metal);\n"
    "    float strength = mix(clamp(specular_strength,0.0,1.0),1.0,metal);\n"
    "    vec3 f = (f0 + (1.0-f0)*pow(1.0-min(vh, 1.0), 5.0))*strength;\n"
    "    return ((1.0-f)*(1.0-metal)*base/3.14159265359 + d*vis*f)*nl;\n"
    "}\n"
    "vec3 sheen_light(vec3 n,vec3 v,vec3 l,vec3 color,float rough){float nl=max(dot(n,l),0.0),nv=max(dot(n,v),0.0);vec3 hs=l+v;float hl=length(hs);if(nl<=0.0||nv<=0.0||hl<=1e-12)return vec3(0.0);vec3 h=hs/hl;float nh=max(dot(n,h),0.0);float alpha=max(rough,0.07);float inv=1.0/alpha;float d=(2.0+inv)*pow(max(1.0-nh*nh,0.0),0.5*inv)/(6.28318530718);float vis=1.0/max(4.0*(nl+nv-nl*nv),1e-6);return color*(d*vis*nl);}\n"
    "vec3 anisotropic_light(vec3 n,vec3 v,vec3 l,vec3 t,vec3 b,vec3 base,float metal,float rough,float ior,float specStrength,vec3 specColor,float strength){float nl=max(dot(n,l),0.0),nv=max(dot(n,v),0.0);vec3 h=normalize(l+v);if(nl<=0.0||nv<=0.0)return vec3(0.0);float alpha=max(rough,0.045)*max(rough,0.045),at=mix(alpha,1.0,strength*strength),ab=alpha;float th=dot(t,h),bh=dot(b,h),nh=max(dot(n,h),0.0);float a2=at*ab;vec3 f=vec3(ab*th,at*bh,a2*nh);float w2=a2/max(dot(f,f),1e-12);float D=a2*w2*w2/3.14159265359;float gv=nl*length(vec3(at*dot(t,v),ab*dot(b,v),nv));float gl=nv*length(vec3(at*dot(t,l),ab*dot(b,l),nl));float V=min(1.0,0.5/max(gv+gl,1e-6));float vh=max(dot(v,h),0.0);float m=clamp(metal,0.0,1.0);vec3 dc=clamp(vec3(dielectric_f0(ior))*specColor,0.0,1.0);vec3 f0=mix(dc,base,m);vec3 F=(f0+(1.0-f0)*pow(1.0-vh,5.0))*mix(clamp(specStrength,0.0,1.0),1.0,m);return (F*D*V+(1.0-F)*(1.0-m)*base/3.14159265359)*nl;}\n"
    "void main() {\n"
    "    vec2 base_uv = material_uv(0);\n"
    "    vec2 mr_uv = material_uv(1);\n"
    "    vec2 normal_uv = material_uv(2);\n"
    "    vec2 occlusion_uv = material_uv(3);\n"
    "    vec2 emissive_uv = material_uv(4);\n"
    "    vec2 specular_uv = material_uv(5);\n"
    "    vec2 specular_color_uv = material_uv(6);\n"
    "    vec2 clearcoat_uv = material_uv(7);\n"
    "    vec2 clearcoat_roughness_uv = material_uv(8);\n"
    "    vec2 clearcoat_normal_uv = material_uv(9);\n"
    "    vec2 sheen_color_uv = material_uv(10);\n"
    "    vec2 sheen_roughness_uv = material_uv(11);\n"
    "    vec2 anisotropy_uv = material_uv(12);\n"
    "    float normal_length = length(v_normal);\n"
    "    vec3 n = normal_length > 1e-12 ? v_normal / normal_length : vec3(0.0);\n"
    "    vec3 anisotropy_t = normalize(v_tangent.xyz - n*dot(n,v_tangent.xyz));\n"
    "    if (length(anisotropy_t) < 1e-6) { vec3 an_dpdx=dFdx(v_world),an_dpdy=dFdy(v_world);vec2 an_uvdx=dFdx(anisotropy_uv),an_uvdy=dFdy(anisotropy_uv);float an_det=an_uvdx.x*an_uvdy.y-an_uvdx.y*an_uvdy.x;anisotropy_t=abs(an_det)>1e-12?normalize((an_dpdx*an_uvdy.y-an_dpdy*an_uvdx.y)/an_det):normalize(cross(n,vec3(0.0,1.0,0.0))); }\n"
    "    vec3 anisotropy_b = normalize(cross(n,anisotropy_t))*(v_tangent.w<0.0?-1.0:1.0);\n"
    "    vec3 clearcoat_n = n;\n"
    "    if (u_normal_textured && normal_length > 1e-12) {\n"
    "        vec3 t, b; float tangent_length = length(v_tangent.xyz);\n"
    "        bool identity_normal_uv = u_uv_set[2] == 0 && all(equal(u_uv_transform[2], vec4(0.0,0.0,1.0,1.0))) && u_uv_rotation[2] == 0.0;\n"
    "        bool authored_tangent = tangent_length > 1e-12 && abs(v_tangent.w) > 0.5 && identity_normal_uv;\n"
    "        if (authored_tangent) {\n"
    "            t = v_tangent.xyz; b = vec3(0.0);\n"
    "        } else {\n"
    "            vec3 dpdx = dFdx(v_world), dpdy = dFdy(v_world);\n"
    "            vec2 duvdx = dFdx(normal_uv), duvdy = dFdy(normal_uv);\n"
    "            float det = duvdx.x*duvdy.y - duvdx.y*duvdy.x;\n"
    "            if (abs(det) > 1e-12) { t = (dpdx*duvdy.y - dpdy*duvdx.y) / det; b = (-dpdx*duvdy.x + dpdy*duvdx.x) / det; }\n"
    "            else { t = vec3(0.0); b = vec3(0.0); }\n"
    "        }\n"
    "        if (length(t) > 1e-12) {\n"
    "            t -= n*dot(n,t); float tl = length(t);\n"
    "            if (tl > 1e-12) {\n"
    "                t /= tl;\n"
    "                if (authored_tangent) b = normalize(cross(n,t)) * (v_tangent.w < 0.0 ? -1.0 : 1.0);\n"
    "                else b -= n*dot(n,b) + t*dot(t,b);\n"
    "                float bl = length(b);\n"
    "                if (bl > 1e-12) {\n"
    "                    b /= bl; vec3 map_n = texture(u_normal_tex, normal_uv).xyz*2.0-1.0;\n"
    "                    map_n.xy *= u_normal_scale; float ml = length(map_n);\n"
    "                    if (ml > 1e-12) n = normalize(t*map_n.x + b*map_n.y + n*map_n.z);\n"
    "                }\n"
    "            }\n"
    "        }\n"
    "    }\n"
    "    if (u_clearcoat_normal_textured && normal_length > 1e-12) {\n"
    "        vec3 t,b; float tangent_length=length(v_tangent.xyz);\n"
    "        bool identity_clearcoat_uv=u_uv_set[9]==0&&all(equal(u_uv_transform[9],vec4(0.0,0.0,1.0,1.0)))&&u_uv_rotation[9]==0.0;\n"
    "        bool authored_clearcoat_tangent=tangent_length>1e-12&&abs(v_tangent.w)>0.5&&identity_clearcoat_uv;\n"
    "        if(authored_clearcoat_tangent){t=v_tangent.xyz;b=vec3(0.0);}else{\n"
    "            vec3 dpdx=dFdx(v_world),dpdy=dFdy(v_world);vec2 duvdx=dFdx(clearcoat_normal_uv),duvdy=dFdy(clearcoat_normal_uv);\n"
    "            float det=duvdx.x*duvdy.y-duvdx.y*duvdy.x;\n"
    "            if(abs(det)>1e-12){t=(dpdx*duvdy.y-dpdy*duvdx.y)/det;b=(-dpdx*duvdy.x+dpdy*duvdx.x)/det;}else{t=vec3(0.0);b=vec3(0.0);}\n"
    "        }\n"
    "        if(length(t)>1e-12){t-=clearcoat_n*dot(clearcoat_n,t);float tl=length(t);if(tl>1e-12){t/=tl;\n"
    "            if(authored_clearcoat_tangent)b=normalize(cross(clearcoat_n,t))*(v_tangent.w<0.0?-1.0:1.0);else b-=clearcoat_n*dot(clearcoat_n,b)+t*dot(t,b);\n"
    "            float bl=length(b);if(bl>1e-12){b/=bl;vec3 map_n=texture(u_clearcoat_normal_tex,clearcoat_normal_uv).xyz*2.0-1.0;map_n.xy*=u_clearcoat_normal_scale;float ml=length(map_n);if(ml>1e-12)clearcoat_n=normalize(t*map_n.x+b*map_n.y+clearcoat_n*map_n.z);}\n"
    "        }}\n"
    "    }\n"
    "    if (u_double_sided && !gl_FrontFacing) n = -n;\n"
    "    if (u_double_sided && !gl_FrontFacing) clearcoat_n = -clearcoat_n;\n"
    "    anisotropy_t=normalize(anisotropy_t-n*dot(n,anisotropy_t));anisotropy_b=normalize(cross(n,anisotropy_t))*(v_tangent.w<0.0?-1.0:1.0);\n"
    "    vec3 l = -u_light_dir;\n"
    "    float diff = max(dot(n, l), 0.0);\n"
    "    vec3 v = normalize(u_view_direction.w > 0.5 ? u_view_direction.xyz : u_eye - v_world);\n"
    "    vec3 h = normalize(l + v);\n"
    "    float spec = pow(max(dot(n, h), 0.0), max(u_params.z, 1.0)) * u_params.y;\n"
    "    vec4 texel = u_textured ? texture(u_tex, base_uv) : vec4(1.0);\n"
    "    float alpha = u_color.a * v_color.a * texel.a;\n"
    "    if (u_alpha_mode == 1 && alpha < u_alpha_cutoff) discard;\n"
    "    vec3 base = u_color.rgb * v_color.rgb * texel.rgb;\n"
    "    float ao = 1.0;\n"
    "    if (u_occlusion_textured) ao = 1.0 + u_occlusion_strength*(texture(u_occlusion_tex, occlusion_uv).r-1.0);\n"
    "    vec2 mr = u_pbr.yz;\n"
    "    if (u_mr_textured) { vec4 packed_mr = texture(u_mr_tex, mr_uv); mr *= packed_mr.bg; }\n"
    "    float specular_strength = u_specular.w*(u_specular_textured?texture(u_specular_tex,specular_uv).a:1.0);\n"
    "    vec3 specular_color = u_specular.rgb*(u_specular_color_textured?texture(u_specular_color_tex,specular_color_uv).rgb:vec3(1.0));\n"
    "    float metal = clamp(mr.x,0.0,1.0);\n"
    "    vec3 dielectric = clamp(vec3(dielectric_f0(u_pbr.w))*specular_color,0.0,1.0);\n"
    "    vec3 f0 = mix(dielectric,base,metal);\n"
    "    float specular_weight = mix(clamp(specular_strength,0.0,1.0),1.0,metal);\n"
    "    float coat_factor = clamp(u_clearcoat.x*(u_clearcoat_textured?texture(u_clearcoat_tex,clearcoat_uv).r:1.0),0.0,1.0);\n"
    "    float coat_roughness = clamp(u_clearcoat.y*(u_clearcoat_roughness_textured?texture(u_clearcoat_roughness_tex,clearcoat_roughness_uv).g:1.0),0.045,1.0);\n"
    "    vec3 sheen_color = u_sheen.rgb*(u_sheen_color_textured?texture(u_sheen_color_tex,sheen_color_uv).rgb:vec3(1.0));\n"
    "    float sheen_roughness = clamp(u_sheen.a*(u_sheen_roughness_textured?texture(u_sheen_roughness_tex,sheen_roughness_uv).a:1.0),0.07,1.0);\n"
    "    float aniso_strength=clamp(u_anisotropy.x,0.0,1.0);vec2 aniso_dir=vec2(1.0,0.0);if(u_anisotropy_textured){vec3 aniso_tex=texture(u_anisotropy_tex,anisotropy_uv).rgb;aniso_dir=aniso_tex.rg*2.0-1.0;aniso_strength*=aniso_tex.b;}float ca=cos(u_anisotropy.y),sa=sin(u_anisotropy.y);aniso_dir=mat2(ca,sa,-sa,ca)*normalize(aniso_dir);vec3 aniso_t=normalize(anisotropy_t*aniso_dir.x+anisotropy_b*aniso_dir.y);vec3 aniso_b=normalize(cross(n,aniso_t));\n"
    "    float coat_fresnel = 0.04 + 0.96*pow(1.0-max(dot(clearcoat_n,v),0.0),5.0);\n"
    "    float visibility = 1.0;\n"
    "    if (u_shadow_params.x > 0.5) {\n"
    "        vec4 light_pos = u_shadow_matrix * vec4(v_world, 1.0);\n"
    "        vec3 uvz = light_pos.xyz / light_pos.w * 0.5 + 0.5;\n"
    "        if (light_pos.w > 0.0 && all(greaterThanEqual(uvz, vec3(0.0))) && all(lessThan(uvz.xy, vec2(1.0))) && uvz.z <= 1.0) {\n"
    "            int radius = int(u_shadow_params.z + 0.5); float sum = 0.0; float count = 0.0;\n"
    "            for (int y=-2; y<=2; y++) for (int x=-2; x<=2; x++) if (abs(x)<=radius && abs(y)<=radius) {\n"
    "                float depth = texture(u_shadow_map, uvz.xy + vec2(float(x),float(y))/u_shadow_resolution).r;\n"
    "                sum += uvz.z-u_shadow_params.y <= depth ? 1.0 : 0.0; count += 1.0;\n"
    "            }\n"
    "            visibility = sum / max(count,1.0);\n"
    "        }\n"
    "    }\n"
    "    vec3 coat = pbr_light(clearcoat_n,v,l,vec3(0.0),0.0,coat_roughness,1.5,1.0,vec3(1.0))*u_light_color*visibility*coat_factor;\n"
    "    vec3 col = base * (u_ambient.rgb * u_ambient.a * ao + u_light_color * diff * visibility)\n"
    "             + u_light_color * spec * visibility;\n"
    "    float env_scale = u_pbr.x > 0.5 ? 1.0-metal : 1.0;\n"
    "    if (u_pbr.x > 0.5) col = base*u_ambient.rgb*u_ambient.a*env_scale*ao + ((aniso_strength>0.0?anisotropic_light(n,v,l,aniso_t,aniso_b,base,mr.x,clamp(mr.y,0.045,1.0),u_pbr.w,specular_strength,specular_color,aniso_strength):pbr_light(n,v,l,base,mr.x,mr.y,u_pbr.w,specular_strength,specular_color))+sheen_light(n,v,l,sheen_color,sheen_roughness))*u_light_color*visibility;\n"
    "    float sky = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);\n"
    "    col += base * mix(u_env_ground.rgb, u_env_sky.rgb, sky) * u_env_sky.a * env_scale * ao * u_material_environment;\n"
    "    if (u_env_map_enabled) {\n"
    "        vec2 env_uv = environment_uv(n);\n"
    "        col += base * textureLod(u_env_map, env_uv, 0.0).rgb * u_env_map_intensity * env_scale * ao * u_material_environment;\n"
    "        if (u_pbr.x > 0.5) {\n"
    "            vec3 env_n=n;if(aniso_strength>0.0){vec3 bent_cross=cross(aniso_b,v);vec3 bent=length(bent_cross)>1e-12?normalize(cross(bent_cross,aniso_b)):n;float bent_mix=pow(1.0-aniso_strength*(1.0-clamp(mr.y,0.0,1.0)),4.0);bent=normalize(mix(bent,n,bent_mix));vec3 bent_reflect=reflect(-v,bent);env_n=normalize(mix(bent_reflect,bent,clamp(mr.y,0.0,1.0)*clamp(mr.y,0.0,1.0)));}\n"
    "            vec3 reflected = reflect(-v, env_n);\n"
    "            vec2 spec_uv = environment_uv(reflected);\n"
    "            float rough = clamp(mr.y, 0.045, 1.0);\n"
    "            vec2 brdf = texture(u_brdf_lut, vec2(max(dot(n,v),0.0),rough)).rg;\n"
    "            col += textureLod(u_env_map, spec_uv, rough*u_env_map_max_lod).rgb * (f0*brdf.x+vec3(brdf.y)) * specular_weight * u_env_map_intensity * ao * u_material_environment;\n"
    "            vec3 coat_reflected = reflect(-v, clearcoat_n);\n"
    "            vec2 coat_uv = environment_uv(coat_reflected);\n"
    "            vec2 coat_brdf = texture(u_brdf_lut, vec2(max(dot(clearcoat_n,v),0.0),coat_roughness)).rg;\n"
    "            coat += textureLod(u_env_map, coat_uv, coat_roughness*u_env_map_max_lod).rgb * (vec3(0.04*coat_brdf.x+coat_brdf.y)) * u_env_map_intensity * ao * coat_factor * u_material_environment;\n"
    "            float sheen_nv=max(dot(n,v),0.0); float sheen_fresnel=pow(1.0-sheen_nv,5.0);\n"
    "            col += sheen_color * textureLod(u_env_map,spec_uv,sheen_roughness*u_env_map_max_lod).rgb * u_env_map_intensity * ao * sheen_fresnel * u_material_environment;\n"
    "        }\n"
    "    }\n"
    "    for (int i = 0; i < u_light_count; i++) {\n"
    "        if ((u_light_mask & (1 << i)) == 0) continue;\n"
    "        Light light = u_lights[i];\n"
    "        vec3 delta = light.position.xyz - v_world;\n"
    "        float distance_to_light = length(delta);\n"
    "        vec3 ld = light.position.w < 0.5 ? -light.direction.xyz : delta / max(distance_to_light, 0.000001);\n"
    "        float falloff = 1.0;\n"
    "        if (light.position.w > 0.5) {\n"
    "            if (light.direction.w > 0.0) {\n"
    "                float range_fade = max(1.0 - distance_to_light / light.direction.w, 0.0);\n"
    "                falloff *= range_fade * range_fade;\n"
    "            }\n"
    "            if (light.attenuation > 0.5) falloff *= 1.0 / max(distance_to_light * distance_to_light, 0.0001);\n"
    "        }\n"
    "        if (light.position.w > 1.5) {\n"
    "            float cone = clamp((dot(-ld, light.direction.xyz) - light.color.w) / (light.inner - light.color.w), 0.0, 1.0);\n"
    "            falloff *= cone * cone * (3.0 - 2.0 * cone);\n"
    "        }\n"
    "        for (int s = 0; s < 2; s++) {\n"
    "            if (u_point_shadow_params[s].x > 0.5 && i == u_point_shadow_indices[s] && light.position.w > 0.5 && light.position.w < 1.5) {\n"
    "                vec3 delta = v_world - light.position.xyz; vec3 ad = abs(delta);\n"
    "                int face = ad.x >= ad.y && ad.x >= ad.z ? (delta.x >= 0.0 ? 0 : 1) : ad.y >= ad.z ? (delta.y >= 0.0 ? 2 : 3) : (delta.z >= 0.0 ? 4 : 5);\n"
    "                vec4 lp = u_point_shadow_matrices[s*6+face] * vec4(v_world, 1.0);\n"
    "                float refz = lp.z / lp.w * 0.5 + 0.5 - u_point_shadow_params[s].y * u_point_shadow_params[s].w / max(distance_to_light * distance_to_light, 0.0001);\n"
    "                if (lp.w > 0.0 && refz >= 0.0 && refz <= 1.0) {\n"
    "                    int radius=int(u_point_shadow_params[s].z+0.5); float sum=0.0; float count=0.0;\n"
    "                    vec3 ray=normalize(delta); vec3 up=abs(ray.y)<0.99?vec3(0.0,1.0,0.0):vec3(1.0,0.0,0.0);\n"
    "                    vec3 tangent=normalize(cross(ray,up)); vec3 bitangent=cross(ray,tangent);\n"
    "                    for(int y=-2;y<=2;y++) for(int x=-2;x<=2;x++) if(abs(x)<=radius&&abs(y)<=radius) {\n"
    "                        vec3 sample_ray=delta+(tangent*float(x)+bitangent*float(y))*(2.0/u_shadow_resolution*length(delta));\n"
    "                        sum+=point_shadow_lookup(s,sample_ray,refz); count+=1.0;\n"
    "                    }\n"
    "                    falloff*=sum/max(count,1.0);\n"
    "                }\n"
    "            }\n"
    "        }\n"
    "        for (int s = 0; s < 2; s++) {\n"
    "            if (u_spot_shadow_params[s].x > 0.5 && i == u_spot_shadow_indices[s] && light.position.w > 1.5) {\n"
    "                vec4 lp = u_spot_shadow_matrices[s] * vec4(v_world, 1.0);\n"
    "                if (lp.w > 0.0) { vec3 uvz = lp.xyz / lp.w * 0.5 + 0.5;\n"
    "                    if (all(greaterThanEqual(uvz, vec3(0.0))) && all(lessThan(uvz.xy, vec2(1.0))) && uvz.z <= 1.0) {\n"
    "                        int radius=int(u_spot_shadow_params[s].z+0.5); float sum=0.0; float count=0.0;\n"
    "                        for(int y=-2;y<=2;y++) for(int x=-2;x<=2;x++) if(abs(x)<=radius&&abs(y)<=radius) {\n"
    "                            sum+=spot_shadow_lookup(s,vec3(uvz.xy+vec2(float(x),float(y))/u_shadow_resolution,uvz.z-u_spot_shadow_params[s].y*u_spot_shadow_params[s].w/max(distance_to_light*distance_to_light,0.0001))); count+=1.0;\n"
    "                        }\n"
    "                        falloff*=sum/max(count,1.0);\n"
    "                    }\n"
    "                }\n"
    "            }\n"
    "        }\n"
    "        float d = max(dot(n, ld), 0.0);\n"
    "        vec3 halfdir = normalize(ld + v);\n"
    "        float s = pow(max(dot(n, halfdir), 0.0), max(u_params.z, 1.0)) * u_params.y;\n"
    "        col += (u_pbr.x > 0.5 ? (aniso_strength>0.0?anisotropic_light(n,v,ld,aniso_t,aniso_b,base,mr.x,clamp(mr.y,0.045,1.0),u_pbr.w,specular_strength,specular_color,aniso_strength):pbr_light(n,v,ld,base,mr.x,mr.y,u_pbr.w,specular_strength,specular_color))+sheen_light(n,v,ld,sheen_color,sheen_roughness) : base*d + vec3(s)) * light.color.rgb * falloff;\n"
    "        if (u_pbr.x > 0.5 && coat_factor > 0.0) coat += pbr_light(clearcoat_n,v,ld,vec3(0.0),0.0,coat_roughness,1.5,1.0,vec3(1.0))*light.color.rgb*falloff*coat_factor;\n"
    "    }\n"
    "    if (u_params.x > 0.5) col = base;\n"
    "    vec3 emissive_texel = u_emissive_textured ? texture(u_emissive_tex, emissive_uv).rgb : vec3(1.0);\n"
    "    col += u_emissive.rgb * emissive_texel;\n"
    "    col = col*(1.0-coat_factor*coat_fresnel)+coat;\n"
    "    float dist = length(u_eye - v_world);\n"
    "    float fog = clamp(1.0 - exp(-dist * u_fog.a), 0.0, 1.0);\n"
    "    col = mix(col, u_fog.rgb, fog);\n"
    "    if (u_tone_map_inline!=0) col=tone_map_color(col*u_exposure_inline,u_tone_map_inline);\n"
    "    if (u_srgb_output) col=encode_srgb(col);\n"
    "    out_color = vec4(col, u_alpha_mode >= 2 ? alpha : 1.0);\n"
    "}\n";

/* --- the program --- */

/* Startup failures are reported to the page as well as to the console: a
   visitor without WebGL2 should be told what happened, not told to open dev
   tools. shell.js defines window.gooseError. */
static void report(const char *what) {
    EM_ASM({ if (window.gooseError) window.gooseError(UTF8ToString($0)); }, what);
}

static GLuint compile_shader(GLenum kind, const char *src, const char *what) {
    GLuint s = glCreateShader(kind);
    glShaderSource(s, 1, &src, NULL);
    glCompileShader(s);
    GLint ok = 0;
    glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (ok) return s;
    char log[2048];
    glGetShaderInfoLog(s, (GLsizei)sizeof(log) - 1, NULL, log);
    fprintf(stderr, "g3_web: %s shader did not compile:\n%s\n", what, log);
    report(log);
    glDeleteShader(s);
    return 0;
}

static int link_program(GLuint vs, GLuint fs) {
    GLuint p = glCreateProgram();
    glAttachShader(p, vs);
    glAttachShader(p, fs);
    glLinkProgram(p);
    GLint ok = 0;
    glGetProgramiv(p, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[2048];
        glGetProgramInfoLog(p, (GLsizei)sizeof(log) - 1, NULL, log);
        fprintf(stderr, "g3_web: program did not link:\n%s\n", log);
        report(log);
        glDeleteProgram(p);
        return 0;
    }
    shader.program = p;
    return 1;
}

static void find_uniforms(void) {
    shader.mvp = glGetUniformLocation(shader.program, "u_mvp");
    shader.view_proj = glGetUniformLocation(shader.program, "u_view_proj");
    shader.view = glGetUniformLocation(shader.program, "u_view");
    shader.model = glGetUniformLocation(shader.program, "u_model");
    shader.normal_matrix = glGetUniformLocation(shader.program, "u_normal_matrix");
    shader.color = glGetUniformLocation(shader.program, "u_color");
    shader.params = glGetUniformLocation(shader.program, "u_params");
    shader.pbr = glGetUniformLocation(shader.program, "u_pbr");
    shader.mr_tex = glGetUniformLocation(shader.program, "u_mr_tex");
    shader.mr_textured = glGetUniformLocation(shader.program, "u_mr_textured");
    shader.normal_tex = glGetUniformLocation(shader.program, "u_normal_tex");
    shader.normal_textured = glGetUniformLocation(shader.program, "u_normal_textured");
    shader.normal_scale = glGetUniformLocation(shader.program, "u_normal_scale");
    shader.occlusion_tex = glGetUniformLocation(shader.program, "u_occlusion_tex");
    shader.occlusion_textured = glGetUniformLocation(shader.program, "u_occlusion_textured");
    shader.occlusion_strength = glGetUniformLocation(shader.program, "u_occlusion_strength");
    shader.emissive = glGetUniformLocation(shader.program, "u_emissive");
    shader.emissive_tex = glGetUniformLocation(shader.program, "u_emissive_tex");
    shader.emissive_textured = glGetUniformLocation(shader.program, "u_emissive_textured");
    shader.specular = glGetUniformLocation(shader.program, "u_specular");
    shader.specular_tex = glGetUniformLocation(shader.program, "u_specular_tex");
    shader.specular_textured = glGetUniformLocation(shader.program, "u_specular_textured");
    shader.specular_color_tex = glGetUniformLocation(shader.program, "u_specular_color_tex");
    shader.specular_color_textured = glGetUniformLocation(shader.program, "u_specular_color_textured");
    shader.clearcoat = glGetUniformLocation(shader.program, "u_clearcoat");
    shader.material_environment = glGetUniformLocation(shader.program, "u_material_environment");
    shader.clearcoat_tex = glGetUniformLocation(shader.program, "u_clearcoat_tex");
    shader.clearcoat_textured = glGetUniformLocation(shader.program, "u_clearcoat_textured");
    shader.clearcoat_roughness_tex = glGetUniformLocation(shader.program, "u_clearcoat_roughness_tex");
    shader.clearcoat_roughness_textured = glGetUniformLocation(shader.program, "u_clearcoat_roughness_textured");
    shader.clearcoat_normal_tex = glGetUniformLocation(shader.program, "u_clearcoat_normal_tex");
    shader.clearcoat_normal_textured = glGetUniformLocation(shader.program, "u_clearcoat_normal_textured");
    shader.clearcoat_normal_scale = glGetUniformLocation(shader.program, "u_clearcoat_normal_scale");
    shader.sheen = glGetUniformLocation(shader.program, "u_sheen");
    shader.sheen_color_tex = glGetUniformLocation(shader.program, "u_sheen_color_tex");
    shader.sheen_color_textured = glGetUniformLocation(shader.program, "u_sheen_color_textured");
    shader.sheen_roughness_tex = glGetUniformLocation(shader.program, "u_sheen_roughness_tex");
    shader.sheen_roughness_textured = glGetUniformLocation(shader.program, "u_sheen_roughness_textured");
    shader.anisotropy = glGetUniformLocation(shader.program, "u_anisotropy");
    shader.anisotropy_tex = glGetUniformLocation(shader.program, "u_anisotropy_tex");
    shader.anisotropy_textured = glGetUniformLocation(shader.program, "u_anisotropy_textured");
    for (int i = 0; i < 13; i++) {
        char name[64];
        snprintf(name, sizeof(name), "u_uv_transform[%d]", i); shader.uv_transform[i] = glGetUniformLocation(shader.program, name);
        snprintf(name, sizeof(name), "u_uv_rotation[%d]", i); shader.uv_rotation[i] = glGetUniformLocation(shader.program, name);
        snprintf(name, sizeof(name), "u_uv_set[%d]", i); shader.uv_set[i] = glGetUniformLocation(shader.program, name);
    }
    shader.eye = glGetUniformLocation(shader.program, "u_eye");
    shader.view_direction = glGetUniformLocation(shader.program, "u_view_direction");
    shader.light_dir = glGetUniformLocation(shader.program, "u_light_dir");
    shader.light_color = glGetUniformLocation(shader.program, "u_light_color");
    shader.ambient = glGetUniformLocation(shader.program, "u_ambient");
    shader.fog = glGetUniformLocation(shader.program, "u_fog");
    shader.tone_map_inline = glGetUniformLocation(shader.program, "u_tone_map_inline");
    shader.exposure_inline = glGetUniformLocation(shader.program, "u_exposure_inline");
    shader.srgb_output = glGetUniformLocation(shader.program, "u_srgb_output");
    shader.tex = glGetUniformLocation(shader.program, "u_tex");
    shader.textured = glGetUniformLocation(shader.program, "u_textured");
    shader.light_count = glGetUniformLocation(shader.program, "u_light_count");
    shader.light_mask = glGetUniformLocation(shader.program, "u_light_mask");
    shader.env_sky = glGetUniformLocation(shader.program, "u_env_sky");
    shader.env_ground = glGetUniformLocation(shader.program, "u_env_ground");
    shader.env_map = glGetUniformLocation(shader.program, "u_env_map");
    shader.env_map_enabled = glGetUniformLocation(shader.program, "u_env_map_enabled");
    shader.env_map_intensity = glGetUniformLocation(shader.program, "u_env_map_intensity");
    shader.env_map_max_lod = glGetUniformLocation(shader.program, "u_env_map_max_lod");
    shader.env_rotation = glGetUniformLocation(shader.program, "u_env_rotation");
    shader.brdf_lut = glGetUniformLocation(shader.program, "u_brdf_lut");
    shader.shadow_map = glGetUniformLocation(shader.program, "u_shadow_map");
    shader.shadow_matrix = glGetUniformLocation(shader.program, "u_shadow_matrix");
    shader.shadow_params = glGetUniformLocation(shader.program, "u_shadow_params");
    shader.shadow_resolution = glGetUniformLocation(shader.program, "u_shadow_resolution");
    shader.point_shadow_maps[0] = glGetUniformLocation(shader.program, "u_point_shadow_maps[0]");
    shader.point_shadow_maps[1] = glGetUniformLocation(shader.program, "u_point_shadow_maps[1]");
    shader.point_shadow_matrices = glGetUniformLocation(shader.program, "u_point_shadow_matrices[0]");
    shader.point_shadow_indices[0] = glGetUniformLocation(shader.program, "u_point_shadow_indices[0]");
    shader.point_shadow_indices[1] = glGetUniformLocation(shader.program, "u_point_shadow_indices[1]");
    shader.point_shadow_params[0] = glGetUniformLocation(shader.program, "u_point_shadow_params[0]");
    shader.point_shadow_params[1] = glGetUniformLocation(shader.program, "u_point_shadow_params[1]");
    shader.spot_shadow_maps[0] = glGetUniformLocation(shader.program, "u_spot_shadow_maps[0]");
    shader.spot_shadow_maps[1] = glGetUniformLocation(shader.program, "u_spot_shadow_maps[1]");
    shader.spot_shadow_matrices[0] = glGetUniformLocation(shader.program, "u_spot_shadow_matrices[0]");
    shader.spot_shadow_matrices[1] = glGetUniformLocation(shader.program, "u_spot_shadow_matrices[1]");
    shader.spot_shadow_indices[0] = glGetUniformLocation(shader.program, "u_spot_shadow_indices[0]");
    shader.spot_shadow_indices[1] = glGetUniformLocation(shader.program, "u_spot_shadow_indices[1]");
    shader.spot_shadow_params[0] = glGetUniformLocation(shader.program, "u_spot_shadow_params[0]");
    shader.spot_shadow_params[1] = glGetUniformLocation(shader.program, "u_spot_shadow_params[1]");
    shader.alpha_mode = glGetUniformLocation(shader.program, "u_alpha_mode");
    shader.alpha_cutoff = glGetUniformLocation(shader.program, "u_alpha_cutoff");
    shader.double_sided = glGetUniformLocation(shader.program, "u_double_sided");
    shader.skin_enabled = glGetUniformLocation(shader.program, "u_skin_enabled");
    shader.joint_palette = glGetUniformLocation(shader.program, "u_joint_palette");
    shader.joint_count = glGetUniformLocation(shader.program, "u_joint_count");
    shader.morph_enabled = glGetUniformLocation(shader.program, "u_morph_enabled");
    shader.morph_positions = glGetUniformLocation(shader.program, "u_morph_positions");
    shader.morph_normals = glGetUniformLocation(shader.program, "u_morph_normals");
    shader.morph_tangents = glGetUniformLocation(shader.program, "u_morph_tangents");
    shader.morph_weights = glGetUniformLocation(shader.program, "u_morph_weights");
    shader.morph_target_count = glGetUniformLocation(shader.program, "u_morph_target_count");
    shader.instanced = glGetUniformLocation(shader.program, "u_instanced");
    shader.user = glGetUniformLocation(shader.program, "u_user[0]");
    shader.lut = glGetUniformLocation(shader.program, "u_lut");
    shader.lut_enabled = glGetUniformLocation(shader.program, "u_lut_enabled");
    for (int i = 0; i < 8; i++) {
        char name[64];
        snprintf(name, sizeof(name), "u_lights[%d].position", i); shader.light_position[i] = glGetUniformLocation(shader.program, name);
        snprintf(name, sizeof(name), "u_lights[%d].direction", i); shader.light_direction[i] = glGetUniformLocation(shader.program, name);
        snprintf(name, sizeof(name), "u_lights[%d].color", i); shader.light_color_extra[i] = glGetUniformLocation(shader.program, name);
        snprintf(name, sizeof(name), "u_lights[%d].inner", i); shader.light_inner[i] = glGetUniformLocation(shader.program, name);
        snprintf(name, sizeof(name), "u_lights[%d].attenuation", i); shader.light_attenuation[i] = glGetUniformLocation(shader.program, name);
    }
}

/* Splice user GLSL into a copy of the lit fragment shader: `header` lands at
   global scope just before main() — after every helper, so it can call them —
   and `u_user[8]` is declared alongside it. `body` runs inside main() where
   the material inputs (base, n, ao, mr, f0, specular_*, coat_*, sheen_*,
   aniso_*, v, l) are resolved but before lighting accumulates; it may
   reassign them, and `g3_emissive_extra` is added into the emissive term. */
static char *assemble_custom_fragment(const char *header, const char *body, const char *tail) {
    const char *main_at = strstr(FRAGMENT_SRC, "void main() {");
    const char *inject_at = strstr(FRAGMENT_SRC, "    float coat_fresnel");
    const char *emissive_at = strstr(FRAGMENT_SRC, "col += u_emissive.rgb * emissive_texel;");
    const char *out_at = strstr(FRAGMENT_SRC, "out_color = vec4(col,");
    if (!main_at || !inject_at || !emissive_at || !out_at || inject_at <= main_at ||
        emissive_at <= inject_at || out_at <= emissive_at) return NULL;
    const char *inject_line = inject_at;
    while (inject_line > FRAGMENT_SRC && inject_line[-1] != '\n') inject_line--;
    const char *out_line = out_at;
    while (out_line > FRAGMENT_SRC && out_line[-1] != '\n') out_line--;
    int has_tail = tail && tail[0];
    static const char user_decl[] = "uniform vec4 u_user[8];\n";
    static const char lut_decl[] = "uniform highp sampler3D u_lut;\nuniform float u_lut_enabled;\n";
    static const char extra_decl[] = "    vec3 g3_emissive_extra = vec3(0.0);\n";
    static const char emissive_orig[] = "col += u_emissive.rgb * emissive_texel;";
    static const char emissive_patched[] = "col += u_emissive.rgb * emissive_texel + g3_emissive_extra;";
    size_t tail_len = has_tail ? strlen(tail) + 1 : 0;
    size_t total = (size_t)(main_at - FRAGMENT_SRC) + sizeof(user_decl) - 1 + sizeof(lut_decl) - 1 +
        strlen(header) + 1 + (size_t)(inject_line - main_at) + sizeof(extra_decl) - 1 +
        strlen(body) + 1 + (size_t)(emissive_at - inject_line) + sizeof(emissive_patched) - 1 +
        (size_t)(out_line - emissive_at) - (sizeof(emissive_orig) - 1) + tail_len +
        strlen(FRAGMENT_SRC) - (size_t)(out_at - FRAGMENT_SRC);
    char *out = malloc(total + 1);
    if (!out) return NULL;
    char *p = out;
    memcpy(p, FRAGMENT_SRC, (size_t)(main_at - FRAGMENT_SRC)); p += main_at - FRAGMENT_SRC;
    memcpy(p, user_decl, sizeof(user_decl) - 1); p += sizeof(user_decl) - 1;
    memcpy(p, lut_decl, sizeof(lut_decl) - 1); p += sizeof(lut_decl) - 1;
    size_t hl = strlen(header); memcpy(p, header, hl); p += hl; *p++ = '\n';
    memcpy(p, main_at, (size_t)(inject_line - main_at)); p += inject_line - main_at;
    memcpy(p, extra_decl, sizeof(extra_decl) - 1); p += sizeof(extra_decl) - 1;
    size_t bl = strlen(body); memcpy(p, body, bl); p += bl; *p++ = '\n';
    memcpy(p, inject_line, (size_t)(emissive_at - inject_line)); p += emissive_at - inject_line;
    memcpy(p, emissive_patched, sizeof(emissive_patched) - 1); p += sizeof(emissive_patched) - 1;
    /* Skip the original emissive statement; the patched copy above replaced
       it, and everything up to the output line follows unchanged apart from
       the optional tail insert. */
    const char *after_emissive = emissive_at + sizeof(emissive_orig) - 1;
    memcpy(p, after_emissive, (size_t)(out_line - after_emissive)); p += out_line - after_emissive;
    if (has_tail) { size_t tl = strlen(tail); memcpy(p, tail, tl); p += tl; *p++ = '\n'; }
    memcpy(p, out_line, strlen(FRAGMENT_SRC) - (size_t)(out_line - FRAGMENT_SRC)); p += strlen(FRAGMENT_SRC) - (out_line - FRAGMENT_SRC);
    *p = 0;
    return out;
}

/* Compile both stages, link them, and look the uniforms up. 0 on any failure,
   after telling the page why. custom_header/custom_body splice user GLSL into
   the lit fragment shader (see assemble_custom_fragment); both NULL builds a
   standard variant. */
static int build_program(unsigned mask, int fast_unlit, int no_fog,
                         const char *custom_header, const char *custom_body, const char *custom_tail) {
    /* Compile only the material samplers this draw actually uses. Disabled
       maps alias the environment sampler but their existing boolean guards
       stay false. No material/shading terms are approximated or dropped. */
    const char *fragment_source = fast_unlit ? UNLIT_FRAGMENT_SRC : FRAGMENT_SRC;
    char *assembled = NULL;
    if (custom_body) {
        assembled = assemble_custom_fragment(custom_header ? custom_header : "", custom_body,
                                             custom_tail ? custom_tail : "");
        if (!assembled) return 0;
        fragment_source = assembled;
    }
    char *fragment = malloc(strlen(fragment_source) + 1024);
    if (!fragment) return 0;
    if (fast_unlit) {
        const char *version_end = strchr(fragment_source, '\n') + 1;
        size_t version_length = (size_t)(version_end - fragment_source);
        memcpy(fragment, fragment_source, version_length);
        char *out = fragment + version_length;
        if (no_fog) out += sprintf(out, "#define G3_NO_FOG 1\n");
        if (mask & 1u) out += sprintf(out, "#define G3_BASE_TEXTURE 1\n");
        if (mask & (1u << 4)) out += sprintf(out, "#define G3_EMISSIVE_TEXTURE 1\n");
        strcpy(out, version_end);
    } else {
        char *out = fragment;
        /* The thirteen sampler declarations are fixed strings; materialize
           them once instead of snprintf-ing a candidate per source line. */
        static char sampler_decls[13][64];
        static size_t sampler_decl_lens[13];
        static int sampler_decls_ready;
        if (!sampler_decls_ready) {
            for (int i = 0; i < 13; i++)
                sampler_decl_lens[i] = (size_t)snprintf(sampler_decls[i], sizeof(sampler_decls[i]),
                                                        "uniform sampler2D %s;\n", material_samplers[i]);
            sampler_decls_ready = 1;
        }
        const char *line = fragment_source;
        while (*line) {
            const char *end = strchr(line, '\n');
            size_t len = end ? (size_t)(end - line + 1) : strlen(line);
            int replaced = 0;
            if (line[0] == 'u') {
                for (int i = 0; i < 13; i++) {
                    if (!(mask & (1u << i)) && len == sampler_decl_lens[i] &&
                        !strncmp(line, sampler_decls[i], len)) {
                        out += sprintf(out, "#define %s u_env_map\n", material_samplers[i]);
                        replaced = 1; break;
                    }
                }
            }
            if (!replaced) { memcpy(out, line, len); out += len; }
            line += len;
        }
        *out = 0;
    }
    free(assembled);
    GLuint vs = compile_shader(GL_VERTEX_SHADER, fast_unlit ? UNLIT_VERTEX_SRC : VERTEX_SRC, "vertex");
    if (!vs) { free(fragment); return 0; }
    GLuint fs = compile_shader(GL_FRAGMENT_SHADER, fragment, fast_unlit ? "unlit fragment" : "fragment");
    free(fragment);
    if (!fs) {
        glDeleteShader(vs);
        return 0;
    }
    int ok = link_program(vs, fs);   /* the program keeps them alive */
    glDeleteShader(vs);
    glDeleteShader(fs);
    if (!ok) return 0;
    find_uniforms();
    shader.texture_mask = mask;
    shader.fast_unlit = fast_unlit;
    shader.no_fog = no_fog;
    shader.custom_id = -1; /* select_material_shader stamps the real id after */
    int unit = 7; /* environment, key shadow, 2 point + 2 spot shadow maps, BRDF: 0..6 */
    for (int i = 0; i < 13; i++)
        shader.texture_units[i] = mask & (1u << i) ? unit++ : -1;
    /* Custom programs always reserve a unit for u_lut; standard programs get
       -1 and never touch the 3D path. The unit index depends only on the
       texture mask, so it stays consistent inside a cache entry. */
    shader.lut_unit = custom_body ? unit : -1;
    return 1;
}

static int ensure_brdf_lut(void) {
    if (brdf_lut_texture) return 1;
    uint8_t pixels[G3_BRDF_LUT_SIZE*G3_BRDF_LUT_SIZE*4];
    g3_brdf_lut_generate(pixels);
    glGenTextures(1,&brdf_lut_texture);
    glBindTexture(GL_TEXTURE_2D,brdf_lut_texture);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D,0,GL_RGBA8,G3_BRDF_LUT_SIZE,G3_BRDF_LUT_SIZE,0,GL_RGBA,GL_UNSIGNED_BYTE,pixels);
    if (glGetError()!=GL_NO_ERROR) {
        glDeleteTextures(1,&brdf_lut_texture);brdf_lut_texture=0;
        report("Could not create GGX BRDF lookup texture.");return 0;
    }
    return 1;
}

/* --- the surface --- */

/* The page picks the canvas once, before `g3_host_start`: the default demo
   uses #canvas, embedders (the gs3d package) pass their own selector. */
static char canvas_selector[256] = "#canvas";

EMSCRIPTEN_KEEPALIVE void g3_host_set_canvas(uint32_t ptr, int32_t len) {
    if (!ptr || len <= 0 || len >= (int32_t)sizeof(canvas_selector)) return;
    if ((uint64_t)ptr + (uint64_t)len > emscripten_get_heap_size()) return;
    memcpy(canvas_selector, (const void *)(uintptr_t)ptr, (size_t)len);
    canvas_selector[len] = '\0';
}

static void set_surface_size(int32_t width, int32_t height) {
    surf_w = width > 0 ? width : 1;
    surf_h = height > 0 ? height : 1;
    emscripten_set_canvas_element_size(canvas_selector, surf_w, surf_h);
    glViewport(0, 0, surf_w, surf_h);
}

uint8_t g3p_init(int32_t width, int32_t height, g3_u8_slice title) {
    (void)title;   /* the page owns the document title */
    EmscriptenWebGLContextAttributes attrs;
    emscripten_webgl_init_context_attributes(&attrs);
    attrs.majorVersion = 2;      /* WebGL2: GLSL ES 3.00, VAOs, u32 indices */
    attrs.minorVersion = 0;
    attrs.alpha = 0;
    attrs.depth = 1;
    attrs.antialias = 1;
    attrs.premultipliedAlpha = 1;
    attrs.preserveDrawingBuffer = 0;
    attrs.failIfMajorPerformanceCaveat = 0;

    ctx = emscripten_webgl_create_context(canvas_selector, &attrs);
    if (ctx <= 0) {
        fprintf(stderr, "g3_web: could not create a WebGL2 context\n");
        report("Could not create a WebGL2 context.");
        return 0;
    }
    emscripten_webgl_make_context_current(ctx);
    cached_material_valid = 0;
    GLint max_fragment_texture_units = 0;
    glGetIntegerv(GL_MAX_TEXTURE_IMAGE_UNITS, &max_fragment_texture_units);
    fragment_texture_units = max_fragment_texture_units;
    if (max_fragment_texture_units < 16) {
        fprintf(stderr, "g3_web: WebGL2 exposes %d fragment texture units; 16 are required\n", max_fragment_texture_units);
        report("This goose-3d build requires at least 16 WebGL2 fragment texture units.");
        emscripten_webgl_destroy_context(ctx);
        ctx = 0;
        return 0;
    }
    GLint max_texture_size = 0;
    glGetIntegerv(GL_MAX_TEXTURE_SIZE, &max_texture_size);
    gpu_max_texture_size = max_texture_size;
    float_color_buffer_supported=emscripten_webgl_enable_extension(ctx,"EXT_color_buffer_float");
    /* RGBA16F targets are blendable without EXT_float_blend, which is needed
       for 32-bit floating-point draw buffers. */
    hdr_color_buffer_supported=float_color_buffer_supported;
    set_surface_size(width, height);

    if (!build_program(0, 0, 0, NULL, NULL, NULL) || !ensure_brdf_lut()) return 0;
    shader_cache[0] = shader; shader_cache_next = 1;

    /* The state the CPU backend also sets: depth LESS, back faces culled,
       counterclockwise front, and a blend that is switched on per item. */
    glEnable(GL_DEPTH_TEST);
    glDepthFunc(GL_LESS);
    glEnable(GL_CULL_FACE);
    glCullFace(GL_BACK);
    glFrontFace(GL_CCW);
    glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    return 1;
}

void g3p_shutdown(void) {
    if (output_program) glDeleteProgram(output_program);
    for (int i = 0; i < 64; i++) if (custom_post_shaders[i].program) glDeleteProgram(custom_post_shaders[i].program);
    if (custom_post_vertex) glDeleteShader(custom_post_vertex);
    if (custom_post_vao) glDeleteVertexArrays(1, &custom_post_vao);
    memset(custom_post_shaders, 0, sizeof(custom_post_shaders)); custom_post_vertex = custom_post_vao = 0;
    if (output_fbo) glDeleteFramebuffers(1, &output_fbo);
    if (output_color) glDeleteTextures(1, &output_color);
    if (output_depth) glDeleteRenderbuffers(1, &output_depth);
    if (output_vao) glDeleteVertexArrays(1, &output_vao);
    output_program = output_fbo = output_color = output_depth = output_vao = 0;
    output_width = output_height = 0;
    if (shadow_program) glDeleteProgram(shadow_program);
    if (shadow_fbo) glDeleteFramebuffers(1, &shadow_fbo);
    if (shadow_texture) glDeleteTextures(1, &shadow_texture);
    for (int s = 0; s < 2; s++) {
        if (point_shadow_textures[s]) glDeleteTextures(1, &point_shadow_textures[s]);
        if (spot_shadow_textures[s]) glDeleteTextures(1, &spot_shadow_textures[s]);
    }
    if (instance_vbo) glDeleteBuffers(1, &instance_vbo);
    free(instance_data); instance_data = NULL; instance_capacity = 0;
    instance_data_count = 0; instance_data_valid = 0; instance_gpu_capacity = 0;
    instance_vbo = 0; scene_draw_calls = 0;
    cached_material_valid = 0; cached_material_program = 0;
    if (brdf_lut_texture) glDeleteTextures(1,&brdf_lut_texture);
    shadow_program = shadow_fbo = shadow_texture = 0;
    point_shadow_textures[0] = point_shadow_textures[1] = 0;
    spot_shadow_textures[0] = spot_shadow_textures[1] = 0;
    brdf_lut_texture=0;
    if (env_prefilter_texture) glDeleteTextures(1,&env_prefilter_texture);
    if (env_prefilter_program) glDeleteProgram(env_prefilter_program);
    if (env_prefilter_fbo) glDeleteFramebuffers(1,&env_prefilter_fbo);
    if (env_prefilter_vao) glDeleteVertexArrays(1,&env_prefilter_vao);
    env_prefilter_texture=env_prefilter_program=env_prefilter_fbo=env_prefilter_vao=0;
    env_prefilter_source_id=-1;env_prefilter_max_lod=0;
    for (int32_t i = 0; i < render_target_count; i++) {
        glDeleteRenderbuffers(1, &render_targets[i].depth);
        glDeleteFramebuffers(1, &render_targets[i].fbo);
    }
    free(render_targets); render_targets = NULL; render_target_count = render_target_cap = 0;
    for (int32_t i = 0; i < texture_count; i++) glDeleteTextures(1, &textures[i]);
    free(textures); textures = NULL; texture_count = 0;
    free(texture_widths); texture_widths=NULL;
    free(texture_is_3d); texture_is_3d=NULL;
    free(texture_heights); texture_heights=NULL;
    free(texture_is_hdr); texture_is_hdr=NULL;
    if (env_sampler) glDeleteSamplers(1, &env_sampler);
    if (env_source_sampler) glDeleteSamplers(1,&env_source_sampler);
    env_sampler = 0;
    env_source_sampler=0;
    output_is_hdr=0;float_color_buffer_supported=0;hdr_color_buffer_supported=0;tone_map_inline_frame=0;output_srgb_inline_frame=0;
    for (int32_t i = 0; i < mesh_count; i++) {
        glDeleteVertexArrays(1, &meshes[i].vao);
        glDeleteBuffers(1, &meshes[i].vbo);
        glDeleteBuffers(1, &meshes[i].ebo);
        glDeleteBuffers(1, &meshes[i].skin_vbo);
        glDeleteTextures(1, &meshes[i].joint_texture);
        glDeleteTextures(1, &meshes[i].morph_position_texture);
        glDeleteTextures(1, &meshes[i].morph_normal_texture);
        glDeleteTextures(1, &meshes[i].morph_tangent_texture);
        glDeleteTextures(1, &meshes[i].morph_weight_texture);
    }
    free(meshes);
    meshes = NULL;
    mesh_count = mesh_cap = 0;
    for (int i = 0; i < 64; i++)
        if (shader_cache[i].program) glDeleteProgram(shader_cache[i].program);
    memset(shader_cache, 0, sizeof(shader_cache));
    shader_cache_next = 0;
    shader.program = 0;
    if (ctx) emscripten_webgl_destroy_context(ctx);
    ctx = 0;
}

int32_t g3p_width(void) { return surf_w; }
int32_t g3p_height(void) { return surf_h; }

/* --- meshes --- */

static void ensure_mesh(int32_t id) {
    if (id < mesh_cap) return;
    int32_t cap = mesh_cap ? mesh_cap : 16;
    while (cap <= id) cap *= 2;
    web_mesh *grown = (web_mesh *)realloc(meshes, sizeof(web_mesh) * (size_t)cap);
    if (!grown) {
        fprintf(stderr, "g3_web: out of memory for mesh %d\n", id);
        return;
    }
    memset(grown + mesh_cap, 0, sizeof(web_mesh) * (size_t)(cap - mesh_cap));
    meshes = grown;
    mesh_cap = cap;
}

void g3p_upload_mesh(int32_t id, g3_vertex_slice verts, g3_u32_slice indices) {
    if (id < 0) return;
    ensure_mesh(id);
    if (id >= mesh_cap) return;
    web_mesh *m = &meshes[id];
    if (!m->vao) {
        glGenVertexArrays(1, &m->vao);
        glGenBuffers(1, &m->vbo);
        glGenBuffers(1, &m->ebo);
    }
    glBindVertexArray(m->vao);

    glBindBuffer(GL_ARRAY_BUFFER, m->vbo);
    if (m->joint_count == 0) {
        glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(sizeof(g3_vertex) * (size_t)verts.len),
                     verts.data, GL_STATIC_DRAW);
    }
    glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, m->ebo);
    glBufferData(GL_ELEMENT_ARRAY_BUFFER, (GLsizeiptr)(sizeof(uint32_t) * (size_t)indices.len),
                 indices.data, GL_STATIC_DRAW);

    /* UV0/1, UV2/3, UV4/5, and UV6/7 are packed into four vec4 attributes.
       Their locations fit alongside skinning, instancing, tangent and colour. */
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 3, GL_FLOAT, GL_FALSE, (GLsizei)sizeof(g3_vertex),
                          (const void *)0);
    glEnableVertexAttribArray(1);
    glVertexAttribPointer(1, 3, GL_FLOAT, GL_FALSE, (GLsizei)sizeof(g3_vertex),
                          (const void *)(sizeof(float) * 3));
    glEnableVertexAttribArray(2);
    glVertexAttribPointer(2, 4, GL_FLOAT, GL_FALSE, (GLsizei)sizeof(g3_vertex),
                          (const void *)(sizeof(float) * 6));
    glEnableVertexAttribArray(7);
    glVertexAttribPointer(7, 4, GL_FLOAT, GL_FALSE, (GLsizei)sizeof(g3_vertex),
                          (const void *)(sizeof(float) * 26));
    glEnableVertexAttribArray(8);
    glVertexAttribPointer(8, 4, GL_FLOAT, GL_FALSE, (GLsizei)sizeof(g3_vertex),
                          (const void *)(sizeof(float) * 14));
    glEnableVertexAttribArray(9);
    glVertexAttribPointer(9, 4, GL_FLOAT, GL_FALSE, (GLsizei)sizeof(g3_vertex),
                          (const void *)(sizeof(float) * 18));
    glEnableVertexAttribArray(14);
    glVertexAttribPointer(14, 4, GL_FLOAT, GL_FALSE, (GLsizei)sizeof(g3_vertex),
                          (const void *)(sizeof(float) * 10));
    glEnableVertexAttribArray(15);
    glVertexAttribPointer(15, 4, GL_FLOAT, GL_FALSE, (GLsizei)sizeof(g3_vertex),
                          (const void *)(sizeof(float) * 22));
    glBindVertexArray(0);

    m->count = (GLsizei)indices.len;
    m->vertex_count = (GLsizei)verts.len;
    if (id >= mesh_count) mesh_count = id + 1;
}

/* Install static JOINTS/WEIGHTS attributes for an optional GPU skin path.
   The regular mesh upload and CPU deformation remain the fallback/reference. */
EMSCRIPTEN_KEEPALIVE uint8_t g3_host_mesh_skin(int32_t id, uint32_t data_ptr,
                                                int32_t float_count, int32_t joint_count) {
    if (id < 0 || id >= mesh_count || !data_ptr || data_ptr % 4 || float_count <= 0 ||
        float_count % 16 || joint_count <= 0 || joint_count > gpu_max_texture_size) return 0;
    web_mesh *m = &meshes[id];
    int32_t vertex_count = float_count / 16;
    if (!m->vao || vertex_count <= 0 || vertex_count != m->vertex_count) return 0;
    uint64_t bytes = (uint64_t)float_count * sizeof(float);
    if ((uint64_t)data_ptr + bytes > emscripten_get_heap_size()) return 0;
    const float *attributes = (const float *)(uintptr_t)data_ptr;
    for (int32_t vertex = 0; vertex < vertex_count; vertex++) {
        for (int32_t set = 0; set < 2; set++) {
            int32_t base = vertex * 16 + set * 8;
            for (int32_t c = 0; c < 4; c++) {
                float joint = attributes[base + c], weight = attributes[base + 4 + c];
                if (!isfinite(joint) || joint < 0.0f || joint >= (float)joint_count ||
                    floorf(joint) != joint || !isfinite(weight) || weight < 0.0f) return 0;
            }
        }
    }
    if (!m->skin_vbo) glGenBuffers(1, &m->skin_vbo);
    glBindVertexArray(m->vao);
    glBindBuffer(GL_ARRAY_BUFFER, m->skin_vbo);
    glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)bytes, attributes, GL_STATIC_DRAW);
    for (GLuint attribute = 3; attribute <= 6; attribute++) {
        glEnableVertexAttribArray(attribute);
        glVertexAttribPointer(attribute, 4, GL_FLOAT, GL_FALSE, 16 * (GLsizei)sizeof(float),
                              (const void *)(uintptr_t)((attribute - 3) * 4 * sizeof(float)));
    }
    glBindVertexArray(0);
    if (!m->joint_texture) glGenTextures(1, &m->joint_texture);
    glBindTexture(GL_TEXTURE_2D, m->joint_texture);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    float *empty = calloc((size_t)joint_count * 16, sizeof(float));
    if (!empty) return 0;
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F, 4, joint_count, 0, GL_RGBA, GL_FLOAT, empty);
    free(empty);
    if (glGetError() != GL_NO_ERROR) { glDeleteTextures(1, &m->joint_texture); m->joint_texture = 0; return 0; }
    m->joint_count = joint_count;
    return 1;
}

EMSCRIPTEN_KEEPALIVE uint8_t g3_host_joint_palette(int32_t id, uint32_t data_ptr, int32_t joint_count) {
    if (id < 0 || id >= mesh_count || !data_ptr || data_ptr % 4 || joint_count <= 0) return 0;
    web_mesh *m = &meshes[id];
    if (!m->joint_texture || m->joint_count != joint_count) return 0;
    uint64_t bytes = (uint64_t)joint_count * 16 * sizeof(float);
    if ((uint64_t)data_ptr + bytes > emscripten_get_heap_size()) return 0;
    const float *matrices = (const float *)(uintptr_t)data_ptr;
    for (int64_t i = 0; i < (int64_t)joint_count * 16; i++) if (!isfinite(matrices[i])) return 0;
    glBindTexture(GL_TEXTURE_2D, m->joint_texture);
    glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 4, joint_count, GL_RGBA, GL_FLOAT, matrices);
    return glGetError() == GL_NO_ERROR;
}

EMSCRIPTEN_KEEPALIVE uint8_t g3_host_mesh_morph(int32_t id, uint32_t positions_ptr,
                                                 uint32_t normals_ptr, uint32_t tangents_ptr, int32_t vertex_count,
                                                 int32_t target_count) {
    if (id < 0 || id >= mesh_count || !positions_ptr || !normals_ptr || !tangents_ptr ||
        positions_ptr % 4 || normals_ptr % 4 || tangents_ptr % 4 || vertex_count <= 0 ||
        target_count <= 0 || target_count > G3_MAX_GPU_MORPH_TARGETS ||
        vertex_count > gpu_max_texture_size || target_count > gpu_max_texture_size) return 0;
    web_mesh *m = &meshes[id];
    if (!m->vao || vertex_count != m->vertex_count || m->morph_position_texture ||
        m->morph_normal_texture || m->morph_tangent_texture || m->morph_weight_texture) return 0;
    uint64_t float_count = (uint64_t)vertex_count * (uint64_t)target_count * 3;
    uint64_t bytes = float_count * sizeof(float), heap_size = emscripten_get_heap_size();
    if (bytes > G3_MAX_GPU_MORPH_BYTES / 3) return 0;
    if ((uint64_t)positions_ptr + bytes > heap_size || (uint64_t)normals_ptr + bytes > heap_size ||
        (uint64_t)tangents_ptr + bytes > heap_size) return 0;
    const float *positions = (const float *)(uintptr_t)positions_ptr;
    const float *normals = (const float *)(uintptr_t)normals_ptr;
    const float *tangents = (const float *)(uintptr_t)tangents_ptr;
    for (uint64_t i = 0; i < float_count; i++)
        if (!isfinite(positions[i]) || !isfinite(normals[i]) || !isfinite(tangents[i])) return 0;

    for (int i = 0; i < 16 && glGetError() != GL_NO_ERROR; i++) { }
    glGenTextures(1, &m->morph_position_texture);
    glGenTextures(1, &m->morph_normal_texture);
    glGenTextures(1, &m->morph_tangent_texture);
    glGenTextures(1, &m->morph_weight_texture);
    if (!m->morph_position_texture || !m->morph_normal_texture || !m->morph_tangent_texture || !m->morph_weight_texture) {
        glDeleteTextures(1, &m->morph_position_texture);
        glDeleteTextures(1, &m->morph_normal_texture);
        glDeleteTextures(1, &m->morph_tangent_texture);
        glDeleteTextures(1, &m->morph_weight_texture);
        m->morph_position_texture = m->morph_normal_texture = m->morph_tangent_texture = m->morph_weight_texture = 0;
        return 0;
    }
    GLuint ids[4] = { m->morph_position_texture, m->morph_normal_texture, m->morph_tangent_texture, m->morph_weight_texture };
    for (int i = 0; i < 4; i++) {
        glBindTexture(GL_TEXTURE_2D, ids[i]);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    }
    glBindTexture(GL_TEXTURE_2D, m->morph_position_texture);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB32F, vertex_count, target_count, 0, GL_RGB, GL_FLOAT, positions);
    glBindTexture(GL_TEXTURE_2D, m->morph_normal_texture);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB32F, vertex_count, target_count, 0, GL_RGB, GL_FLOAT, normals);
    glBindTexture(GL_TEXTURE_2D, m->morph_tangent_texture);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB32F, vertex_count, target_count, 0, GL_RGB, GL_FLOAT, tangents);
    glBindTexture(GL_TEXTURE_2D, m->morph_weight_texture);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_R32F, target_count, 1, 0, GL_RED, GL_FLOAT, NULL);
    GLenum error = glGetError();
    if (error != GL_NO_ERROR) {
        while (glGetError() != GL_NO_ERROR) { }
        glDeleteTextures(1, &m->morph_position_texture);
        glDeleteTextures(1, &m->morph_normal_texture);
        glDeleteTextures(1, &m->morph_tangent_texture);
        glDeleteTextures(1, &m->morph_weight_texture);
        m->morph_position_texture = m->morph_normal_texture = m->morph_tangent_texture = m->morph_weight_texture = 0;
        return 0;
    }
    m->morph_target_count = target_count;
    return 1;
}

EMSCRIPTEN_KEEPALIVE uint8_t g3_host_morph_weights(int32_t id, uint32_t data_ptr, int32_t target_count) {
    if (id < 0 || id >= mesh_count || !data_ptr || data_ptr % 4 || target_count <= 0) return 0;
    web_mesh *m = &meshes[id];
    if (!m->morph_weight_texture || m->morph_target_count != target_count) return 0;
    uint64_t bytes = (uint64_t)target_count * sizeof(float);
    if ((uint64_t)data_ptr + bytes > emscripten_get_heap_size()) return 0;
    const float *weights = (const float *)(uintptr_t)data_ptr;
    for (int32_t i = 0; i < target_count; i++) if (!isfinite(weights[i])) return 0;
    glBindTexture(GL_TEXTURE_2D, m->morph_weight_texture);
    glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, target_count, 1, GL_RED, GL_FLOAT, weights);
    return glGetError() == GL_NO_ERROR;
}

EMSCRIPTEN_KEEPALIVE void g3_host_mesh_morph_release(int32_t id) {
    if (id < 0 || id >= mesh_count) return;
    web_mesh *m = &meshes[id];
    glDeleteTextures(1, &m->morph_position_texture);
    glDeleteTextures(1, &m->morph_normal_texture);
    glDeleteTextures(1, &m->morph_tangent_texture);
    glDeleteTextures(1, &m->morph_weight_texture);
    m->morph_position_texture = m->morph_normal_texture = m->morph_tangent_texture = m->morph_weight_texture = 0;
    m->morph_target_count = 0;
}

void g3p_release_mesh(int32_t id) {
    if (id < 0 || id >= mesh_count) return;
    web_mesh *m = &meshes[id];
    glDeleteVertexArrays(1, &m->vao);
    glDeleteBuffers(1, &m->vbo);
    glDeleteBuffers(1, &m->ebo);
    glDeleteBuffers(1, &m->skin_vbo);
    glDeleteTextures(1, &m->joint_texture);
    glDeleteTextures(1, &m->morph_position_texture);
    glDeleteTextures(1, &m->morph_normal_texture);
    glDeleteTextures(1, &m->morph_weight_texture);
    memset(m, 0, sizeof(*m));
}

static int upload_instance_data(g3_draw_item_slice items, int64_t first, int32_t count) {
    if (count < 2 || first < 0 || first + count > items.len ||
        (size_t)count > SIZE_MAX / (12 * sizeof(float))) return 0;
    size_t float_count = (size_t)count * 12;
    if (float_count > instance_capacity) {
        float *grown = realloc(instance_data, float_count * sizeof(float));
        if (!grown) return 0;
        instance_data = grown;
        instance_capacity = float_count;
        instance_data_valid = 0;
    }
    int32_t first_changed = count, last_changed = -1;
    for (int32_t i = 0; i < count; i++) {
        float *dst = instance_data + (size_t)i * 12;
        const float *m = items.data[first + i].model.m;
        int changed = !instance_data_valid || i >= instance_data_count;
        for (int row = 0; row < 3; row++) {
            const float values[4] = { m[row], m[4 + row], m[8 + row], m[12 + row] };
            for (int column = 0; column < 4; column++) {
                size_t at = (size_t)row * 4 + column;
                if (!instance_data_valid || i >= instance_data_count || dst[at] != values[column]) changed = 1;
                dst[at] = values[column];
            }
        }
        if (changed) {
            if (first_changed == count) first_changed = i;
            last_changed = i;
        }
    }
    if (!instance_vbo) glGenBuffers(1, &instance_vbo);
    if (!instance_vbo) return 0;
    glBindBuffer(GL_ARRAY_BUFFER, instance_vbo);
    if (float_count > instance_gpu_capacity) {
        glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(float_count * sizeof(float)), instance_data, GL_STREAM_DRAW);
        instance_gpu_capacity = float_count;
    } else if (last_changed >= first_changed) {
        size_t offset = (size_t)first_changed * 12;
        size_t length = (size_t)(last_changed - first_changed + 1) * 12;
        glBufferSubData(GL_ARRAY_BUFFER, (GLintptr)(offset * sizeof(float)),
                        (GLsizeiptr)(length * sizeof(float)), instance_data + offset);
    }
    instance_data_valid = 1;
    instance_data_count = count;
    /* Polling GL errors here stalls the driver every frame. The backend
       already checks and reports the first frame's error after drawing. */
    return 1;
}

/* Locations 11-13 carry affine model rows; the shared camera matrix builds MVP. */
static void bind_instance_attributes(web_mesh *mesh) {
    if (mesh->instance_attributes_enabled) return;
    glBindBuffer(GL_ARRAY_BUFFER, instance_vbo);
    for (GLuint row = 0; row < 3; row++) {
        glEnableVertexAttribArray(11 + row);
        glVertexAttribPointer(11 + row, 4, GL_FLOAT, GL_FALSE,
                              12 * (GLsizei)sizeof(float), (const void *)((uintptr_t)(row * 4) * sizeof(float)));
        glVertexAttribDivisor(11 + row, 1);
    }
    mesh->instance_attributes_enabled = 1;
}

static void clear_instance_attributes(web_mesh *mesh) {
    if (!mesh->instance_attributes_enabled) return;
    glBindVertexArray(mesh->vao);
    for (GLuint location = 11; location <= 13; location++) {
        glVertexAttribDivisor(location, 0);
        glDisableVertexAttribArray(location);
    }
    mesh->instance_attributes_enabled = 0;
}

static int same_vec4(g3_vec4 a, g3_vec4 b) {
    return a.x == b.x && a.y == b.y && a.z == b.z && a.w == b.w;
}

static int same_uv_transform(g3_uv_transform a, g3_uv_transform b) {
    return a.offset.x == b.offset.x && a.offset.y == b.offset.y &&
           a.scale.x == b.scale.x && a.scale.y == b.scale.y && a.rotation == b.rotation && a.texcoord == b.texcoord;
}

static int shadow_compatible(const g3_draw_item *a, const g3_draw_item *b) {
    return a->mesh == b->mesh && a->params.w <= 0.5f && b->params.w <= 0.5f &&
           a->texture == b->texture && a->alpha_mode == b->alpha_mode &&
           a->color.w == b->color.w && a->alpha_cutoff == b->alpha_cutoff &&
           a->double_sided == b->double_sided && same_uv_transform(a->base_color_uv, b->base_color_uv);
}

static int scene_compatible(const g3_draw_item *a, const g3_draw_item *b) {
    return a->mesh == b->mesh && a->params.w <= 0.5f && b->params.w <= 0.5f &&
           same_vec4(a->color, b->color) && same_vec4(a->params, b->params) &&
           a->texture == b->texture && a->alpha_mode == b->alpha_mode &&
           a->alpha_cutoff == b->alpha_cutoff && same_vec4(a->pbr, b->pbr) &&
           a->metallic_roughness_texture == b->metallic_roughness_texture &&
           a->normal_texture == b->normal_texture && a->normal_scale == b->normal_scale &&
           a->occlusion_texture == b->occlusion_texture &&
           a->occlusion_strength == b->occlusion_strength &&
           same_vec4(a->emissive, b->emissive) &&
           a->emissive_texture == b->emissive_texture &&
           same_vec4(a->specular, b->specular) &&
           a->specular_texture == b->specular_texture &&
           a->specular_color_texture == b->specular_color_texture &&
           a->clearcoat.x == b->clearcoat.x && a->clearcoat.y == b->clearcoat.y &&
           a->clearcoat_texture == b->clearcoat_texture &&
           a->clearcoat_roughness_texture == b->clearcoat_roughness_texture &&
           a->clearcoat_normal_texture == b->clearcoat_normal_texture &&
           a->clearcoat_normal_scale == b->clearcoat_normal_scale &&
           a->environment_intensity == b->environment_intensity &&
           same_vec4(a->sheen,b->sheen) && a->sheen_color_texture == b->sheen_color_texture &&
           a->sheen_roughness_texture == b->sheen_roughness_texture &&
           same_vec4(a->anisotropy,b->anisotropy) && a->anisotropy_texture == b->anisotropy_texture &&
           a->double_sided == b->double_sided &&
           same_uv_transform(a->base_color_uv, b->base_color_uv) &&
           same_uv_transform(a->metallic_roughness_uv, b->metallic_roughness_uv) &&
           same_uv_transform(a->normal_uv, b->normal_uv) &&
           same_uv_transform(a->occlusion_uv, b->occlusion_uv) &&
           same_uv_transform(a->emissive_uv, b->emissive_uv) &&
           same_uv_transform(a->specular_uv, b->specular_uv) &&
           same_uv_transform(a->specular_color_uv, b->specular_color_uv) &&
           same_uv_transform(a->clearcoat_uv, b->clearcoat_uv) &&
           same_uv_transform(a->clearcoat_roughness_uv, b->clearcoat_roughness_uv) &&
           same_uv_transform(a->clearcoat_normal_uv, b->clearcoat_normal_uv) &&
           same_uv_transform(a->sheen_color_uv,b->sheen_color_uv) &&
           same_uv_transform(a->sheen_roughness_uv,b->sheen_roughness_uv) &&
           same_uv_transform(a->anisotropy_uv,b->anisotropy_uv) &&
           a->shader == b->shader && a->lut_texture == b->lut_texture &&
           a->light_mask == b->light_mask &&
           same_vec4(a->user0,b->user0) && same_vec4(a->user1,b->user1) &&
           same_vec4(a->user2,b->user2) && same_vec4(a->user3,b->user3) &&
           same_vec4(a->user4,b->user4) && same_vec4(a->user5,b->user5) &&
           same_vec4(a->user6,b->user6) && same_vec4(a->user7,b->user7);
}

EMSCRIPTEN_KEEPALIVE int32_t g3_host_scene_draw_calls(void) { return scene_draw_calls; }
#ifdef G3_BENCHMARK_TIMING
EMSCRIPTEN_KEEPALIVE double g3_host_scene_draw_ms(void) { return last_scene_draw_ms; }
#endif

/* Grow the parallel texture arrays so slot `id` exists, zero-filled. */
static int texture_reserve(int32_t id) {
    if (id < texture_count) return 1;
    size_t count = (size_t)id + 1;
    GLuint *grown = realloc(textures, count * sizeof(*textures));
    if (!grown) return 0;
    textures = grown;
    int32_t *gw = realloc(texture_widths, count * sizeof(*texture_widths));
    if (!gw) return 0;
    texture_widths = gw;
    int32_t *gh = realloc(texture_heights, count * sizeof(*texture_heights));
    if (!gh) return 0;
    texture_heights = gh;
    int32_t *gi = realloc(texture_is_hdr, count * sizeof(*texture_is_hdr));
    if (!gi) return 0;
    texture_is_hdr = gi;
    int32_t *g3 = realloc(texture_is_3d, count * sizeof(*texture_is_3d));
    if (!g3) return 0;
    texture_is_3d = g3;
    memset(textures + texture_count, 0, (count - (size_t)texture_count) * sizeof(*textures));
    memset(texture_widths + texture_count, 0, (count - (size_t)texture_count) * sizeof(*texture_widths));
    memset(texture_heights + texture_count, 0, (count - (size_t)texture_count) * sizeof(*texture_heights));
    memset(texture_is_hdr + texture_count, 0, (count - (size_t)texture_count) * sizeof(*texture_is_hdr));
    memset(texture_is_3d + texture_count, 0, (count - (size_t)texture_count) * sizeof(*texture_is_3d));
    texture_count = id + 1;
    return 1;
}

static void upload_texture(int32_t id, g3_u8_slice pixels, int32_t width, int32_t height, int srgb) {
    if (id < 0 || width <= 0 || height <= 0 || pixels.len != (int64_t)width * height * 4) return;
    cached_material_valid = 0;
    if (!texture_reserve(id)) return;
    /* A texture object has one target for life: switching 2D<->3D needs a
       fresh name, which also drops any FBO attachment (3D ids are never
       render targets). */
    if (texture_is_3d[id]) { glDeleteTextures(1, &textures[id]); textures[id] = 0; texture_is_3d[id] = 0; }
    if (!textures[id]) glGenTextures(1, &textures[id]);
    if (env_prefilter_source_id == id) {
        if (env_prefilter_texture) glDeleteTextures(1,&env_prefilter_texture);
        env_prefilter_texture=0; env_prefilter_source_id=-1; env_prefilter_max_lod=0;
    }
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, srgb ? GL_SRGB8_ALPHA8 : GL_RGBA8, width, height, 0, GL_RGBA, GL_UNSIGNED_BYTE, pixels.data);
    texture_widths[id]=width;texture_heights[id]=height;
    texture_is_hdr[id]=0;
}

static void upload_texture_hdr(int32_t id, g3_f32_slice pixels, int32_t width, int32_t height) {
    if (id < 0 || width <= 0 || height <= 0 || pixels.len != (int64_t)width * height * 4) return;
    cached_material_valid = 0;
    if (!texture_reserve(id)) return;
    if (texture_is_3d[id]) { glDeleteTextures(1,&textures[id]); textures[id]=0; texture_is_3d[id]=0; }
    if (!textures[id]) glGenTextures(1,&textures[id]);
    if (env_prefilter_source_id==id) {
        if(env_prefilter_texture)glDeleteTextures(1,&env_prefilter_texture);
        env_prefilter_texture=0;env_prefilter_source_id=-1;env_prefilter_max_lod=0;
    }
    glBindTexture(GL_TEXTURE_2D,textures[id]);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D,0,GL_RGBA16F,width,height,0,GL_RGBA,GL_FLOAT,pixels.data);
    texture_widths[id]=width;texture_heights[id]=height;texture_is_hdr[id]=1;
}

void g3p_upload_texture(int32_t id, g3_u8_slice pixels, int32_t width, int32_t height) {
    upload_texture(id, pixels, width, height, 0);
}

void g3p_upload_texture_srgb(int32_t id, g3_u8_slice pixels, int32_t width, int32_t height) {
    upload_texture(id, pixels, width, height, 1);
}

void g3p_upload_texture_hdr(int32_t id, g3_f32_slice pixels, int32_t width, int32_t height) {
    upload_texture_hdr(id,pixels,width,height);
}

/* RGBA8 3D texture for custom material shaders (u_lut). Linear filtering and
   clamp-to-edge on all axes, matching the 2D defaults. */
void g3p_upload_texture_3d(int32_t id, g3_u8_slice pixels, int32_t width, int32_t height, int32_t depth) {
    if (id < 0 || width <= 0 || height <= 0 || depth <= 0 ||
        pixels.len != (int64_t)width * height * depth * 4) return;
    cached_material_valid = 0;
    if (!texture_reserve(id)) return;
    /* Opposite direction of the 2D paths: a live 2D name cannot back a 3D
       target, so recycle it before binding GL_TEXTURE_3D. */
    if (textures[id] && !texture_is_3d[id]) { glDeleteTextures(1,&textures[id]); textures[id]=0; }
    if (!textures[id]) glGenTextures(1,&textures[id]);
    glBindTexture(GL_TEXTURE_3D,textures[id]);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_MIN_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_WRAP_R,GL_CLAMP_TO_EDGE);
    glTexImage3D(GL_TEXTURE_3D,0,GL_RGBA8,width,height,depth,0,GL_RGBA,GL_UNSIGNED_BYTE,pixels.data);
    texture_widths[id]=width;texture_heights[id]=height;texture_is_hdr[id]=0;texture_is_3d[id]=1;
}

/* Half-float (RGBA16F) uploads for DataTexture/Data3DTexture LUTs. `data` is
   the raw little-endian uint16 stream: 8 bytes per texel. Linear filtering
   on 16F is core in WebGL2, so the same sampler state as the other paths
   applies. */
static uint16_t *aligned_f16_copy(const uint8_t *data, int64_t len) {
    uint16_t *out = malloc((size_t)len);
    if (out) memcpy(out, data, (size_t)len);
    return out;
}

void g3p_upload_texture_f16(int32_t id, g3_u8_slice pixels, int32_t width, int32_t height) {
    if (id < 0 || width <= 0 || height <= 0 || pixels.len != (int64_t)width * height * 8) return;
    cached_material_valid = 0;
    if (!texture_reserve(id)) return;
    if (texture_is_3d[id]) { glDeleteTextures(1, &textures[id]); textures[id] = 0; texture_is_3d[id] = 0; }
    if (!textures[id]) glGenTextures(1, &textures[id]);
    if (env_prefilter_source_id == id) {
        if (env_prefilter_texture) glDeleteTextures(1,&env_prefilter_texture);
        env_prefilter_texture=0; env_prefilter_source_id=-1; env_prefilter_max_lod=0;
    }
    uint16_t *copy = aligned_f16_copy(pixels.data, pixels.len);
    if (!copy) return;
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA16F, width, height, 0, GL_RGBA, GL_HALF_FLOAT, copy);
    free(copy);
    texture_widths[id]=width;texture_heights[id]=height;texture_is_hdr[id]=0;
}

void g3p_upload_texture_3d_f16(int32_t id, g3_u8_slice pixels, int32_t width, int32_t height, int32_t depth) {
    if (id < 0 || width <= 0 || height <= 0 || depth <= 0 ||
        pixels.len != (int64_t)width * height * depth * 8) return;
    cached_material_valid = 0;
    if (!texture_reserve(id)) return;
    if (textures[id] && !texture_is_3d[id]) { glDeleteTextures(1,&textures[id]); textures[id]=0; }
    if (!textures[id]) glGenTextures(1,&textures[id]);
    uint16_t *copy = aligned_f16_copy(pixels.data, pixels.len);
    if (!copy) return;
    glBindTexture(GL_TEXTURE_3D,textures[id]);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_MIN_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_3D,GL_TEXTURE_WRAP_R,GL_CLAMP_TO_EDGE);
    glTexImage3D(GL_TEXTURE_3D,0,GL_RGBA16F,width,height,depth,0,GL_RGBA,GL_HALF_FLOAT,copy);
    free(copy);
    texture_widths[id]=width;texture_heights[id]=height;texture_is_hdr[id]=0;texture_is_3d[id]=1;
}

static GLenum render_target_internal(int32_t format) {
    return format == 2 ? GL_RGBA32F : format == 1 ? GL_RGBA16F : GL_RGBA8;
}
static GLenum render_target_read_type(int32_t format) {
    return format ? GL_FLOAT : GL_UNSIGNED_BYTE;
}

uint8_t g3p_create_render_target(int32_t id, int32_t width, int32_t height, int32_t format) {
    if (id < 0 || width <= 0 || height <= 0 || width > gpu_max_texture_size || height > gpu_max_texture_size ||
        (uint64_t)width * (uint64_t)height > 4194304ull || format < 0 || format > 2) return 0;
    /* Float and half-float targets need colour-renderable float support. */
    if (format && !float_color_buffer_supported) return 0;
    if (!texture_reserve(id)) return 0;
    if (texture_is_3d[id]) { glDeleteTextures(1, &textures[id]); textures[id] = 0; texture_is_3d[id] = 0; }
    if (!textures[id]) glGenTextures(1, &textures[id]);
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, render_target_internal(format), width, height, 0, GL_RGBA,
                 render_target_read_type(format), NULL);
    texture_widths[id] = width; texture_heights[id] = height;
    texture_is_hdr[id] = format ? 1 : 0;
    GLuint fbo = 0, depth = 0;
    glGenFramebuffers(1, &fbo);
    glGenRenderbuffers(1, &depth);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, textures[id], 0);
    glBindRenderbuffer(GL_RENDERBUFFER, depth);
    glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT16, width, height);
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER, depth);
    GLenum status = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    if (status != GL_FRAMEBUFFER_COMPLETE) {
        fprintf(stderr, "g3_web: render target %d framebuffer incomplete (0x%x)\n", id, status);
        glDeleteRenderbuffers(1, &depth); glDeleteFramebuffers(1, &fbo); g3p_release_texture(id);
        return 0;
    }
    if (render_target_count == render_target_cap) {
        int32_t cap = render_target_cap ? render_target_cap * 2 : 8;
        web_render_target *grown = realloc(render_targets, (size_t)cap * sizeof(*grown));
        if (!grown) { glDeleteRenderbuffers(1, &depth); glDeleteFramebuffers(1, &fbo); g3p_release_texture(id); return 0; }
        render_targets = grown; render_target_cap = cap;
    }
    render_targets[render_target_count++] = (web_render_target){ id, fbo, depth, 0, format };
    return 1;
}

int32_t g3p_texture_width(int32_t id) { return id >= 0 && id < texture_count ? texture_widths[id] : 0; }
int32_t g3p_texture_height(int32_t id) { return id >= 0 && id < texture_count ? texture_heights[id] : 0; }

uint8_t g3p_resize_render_target(int32_t id, int32_t width, int32_t height, int32_t format) {
    web_render_target *target = NULL;
    for (int32_t i = 0; i < render_target_count; i++) if (render_targets[i].id == id) { target = &render_targets[i]; break; }
    if (!target || width <= 0 || height <= 0 || width > gpu_max_texture_size || height > gpu_max_texture_size ||
        (uint64_t)width * (uint64_t)height > 4194304ull || format < 0 || format > 2) return 0;
    if (format && !float_color_buffer_supported) return 0;
    while (glGetError() != GL_NO_ERROR) { }
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    glTexImage2D(GL_TEXTURE_2D, 0, render_target_internal(format), width, height, 0, GL_RGBA,
                 render_target_read_type(format), NULL);
    glBindRenderbuffer(GL_RENDERBUFFER, target->depth);
    glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT16, width, height);
    glBindFramebuffer(GL_FRAMEBUFFER, target->fbo);
    GLenum status = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    GLenum error = glGetError();
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    if (error != GL_NO_ERROR || status != GL_FRAMEBUFFER_COMPLETE) {
        glBindTexture(GL_TEXTURE_2D, textures[id]);
        glTexImage2D(GL_TEXTURE_2D, 0, render_target_internal(target->format), texture_widths[id],
                     texture_heights[id], 0, GL_RGBA, render_target_read_type(target->format), NULL);
        glBindRenderbuffer(GL_RENDERBUFFER, target->depth);
        glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT16, texture_widths[id], texture_heights[id]);
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        return 0;
    }
    texture_widths[id] = width; texture_heights[id] = height;
    target->format = format;
    texture_is_hdr[id] = format ? 1 : 0;
    if (target->mipmapped) {
        glBindTexture(GL_TEXTURE_2D, textures[id]);
        glGenerateMipmap(GL_TEXTURE_2D);
    }
    return 1;
}

/* Read a rect out of a render target. (x, y) is a top-left origin in target
   pixels; rows come back bottom-up like glReadPixels, so callers flip. */
uint8_t g3p_render_target_read(int32_t id, int32_t x, int32_t y, int32_t w, int32_t h, g3_u8_slice pixels) {
    web_render_target *target = NULL;
    for (int32_t i = 0; i < render_target_count; i++) if (render_targets[i].id == id) { target = &render_targets[i]; break; }
    int32_t texel_bytes = target->format ? 16 : 4;
    if (!target || !pixels.data || w <= 0 || h <= 0 || x < 0 || y < 0 ||
        x + w > texture_widths[id] || y + h > texture_heights[id] ||
        pixels.len < (int64_t)w * (int64_t)h * texel_bytes) return 0;
    GLint prev_fbo = 0;
    glGetIntegerv(GL_FRAMEBUFFER_BINDING, &prev_fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, target->fbo);
    glReadPixels(x, texture_heights[id] - y - h, w, h, GL_RGBA, render_target_read_type(target->format), (void *)(uintptr_t)pixels.data);
    glBindFramebuffer(GL_FRAMEBUFFER, (GLuint)prev_fbo);
    return 1;
}

/* glGetTexImage is GLES 3.1; the emscripten GLES3 headers bundled here stop
   at 3.0, so declare it explicitly. */
extern void glGetTexImage(GLenum target, GLint level, GLenum format, GLenum type, void *pixels);

/* Read back an uploaded texture's base level. glGetTexImage has no sub-rect
   form, so the whole level comes down and the requested rows are copied out.
   GL returns rows in the same order texImage2D was given them, which is the
   upload order the engine documents (first row = v=0). */
uint8_t g3p_texture_read(int32_t id, int32_t x, int32_t y, int32_t w, int32_t h, g3_u8_slice pixels) {
    if (id < 0 || id >= texture_count || !textures[id] || !pixels.data ||
        w <= 0 || h <= 0 || x < 0 || y < 0 ||
        x + w > texture_widths[id] || y + h > texture_heights[id] ||
        pixels.len < (int64_t)w * (int64_t)h * 4) return 0;
    int32_t tw = texture_widths[id], th = texture_heights[id];
    uint8_t *full = (uint8_t *)malloc((size_t)tw * (size_t)th * 4);
    if (!full) return 0;
    GLint prev = 0;
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &prev);
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    glGetTexImage(GL_TEXTURE_2D, 0, GL_RGBA, GL_UNSIGNED_BYTE, full);
    glBindTexture(GL_TEXTURE_2D, (GLuint)prev);
    for (int32_t row = 0; row < h; row++) {
        memcpy((void *)(uintptr_t)(pixels.data + (size_t)row * (size_t)w * 4),
               full + ((size_t)(y + row) * (size_t)tw + (size_t)x) * 4, (size_t)w * 4);
    }
    free(full);
    return 1;
}

uint8_t g3p_texture_read_hdr(int32_t id, int32_t x, int32_t y, int32_t w, int32_t h, g3_f32_slice pixels) {
    if (id < 0 || id >= texture_count || !textures[id] || !pixels.data ||
        w <= 0 || h <= 0 || x < 0 || y < 0 ||
        x + w > texture_widths[id] || y + h > texture_heights[id] ||
        pixels.len < (int64_t)w * (int64_t)h * 4) return 0;
    int32_t tw = texture_widths[id], th = texture_heights[id];
    float *full = (float *)malloc((size_t)tw * (size_t)th * 16);
    if (!full) return 0;
    GLint prev = 0;
    glGetIntegerv(GL_TEXTURE_BINDING_2D, &prev);
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    glGetTexImage(GL_TEXTURE_2D, 0, GL_RGBA, GL_FLOAT, full);
    GLenum err = glGetError();
    glBindTexture(GL_TEXTURE_2D, (GLuint)prev);
    if (err != GL_NO_ERROR) { free(full); return 0; }
    for (int32_t row = 0; row < h; row++) {
        memcpy((void *)(uintptr_t)(pixels.data + (size_t)row * (size_t)w * 4),
               full + ((size_t)(y + row) * (size_t)tw + (size_t)x) * 4, (size_t)w * 16);
    }
    free(full);
    return 1;
}

/* Browser assets are fetched and decoded by web/assets.js. */
uint8_t g3p_load_radiance_hdr(int32_t id, g3_u8_slice path) {
    (void)id; (void)path;
    return 0;
}

/* Native Goose programs use the CPU backend's libpng/libjpeg decoder.
   Browser assets are fetched and decoded by web/assets.js. */
int32_t g3p_decode_texture_srgb(int32_t id, g3_u8_slice encoded) {
    (void)id; (void)encoded;
    return 1;
}
int32_t g3p_decode_texture_linear(int32_t id, g3_u8_slice encoded) {
    (void)id; (void)encoded;
    return 1;
}

void g3p_texture_wrap(int32_t id, int32_t wrap_u, int32_t wrap_v) {
    if (id < 0 || id >= texture_count || !textures[id] || wrap_u < 0 || wrap_u > 2 || wrap_v < 0 || wrap_v > 2) return;
    const GLint modes[3] = { GL_CLAMP_TO_EDGE, GL_REPEAT, GL_MIRRORED_REPEAT };
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, modes[wrap_u]);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, modes[wrap_v]);
}

void g3p_texture_filter(int32_t id, int32_t min_filter, int32_t mag_filter) {
    int valid_min = min_filter == GL_NEAREST || min_filter == GL_LINEAR ||
                    (min_filter >= GL_NEAREST_MIPMAP_NEAREST && min_filter <= GL_LINEAR_MIPMAP_LINEAR);
    if (id < 0 || id >= texture_count || !textures[id] || !valid_min ||
        (mag_filter != GL_NEAREST && mag_filter != GL_LINEAR)) return;
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    if (min_filter >= GL_NEAREST_MIPMAP_NEAREST && min_filter <= GL_LINEAR_MIPMAP_LINEAR) glGenerateMipmap(GL_TEXTURE_2D);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, min_filter);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, mag_filter);
    for (int32_t i = 0; i < render_target_count; i++) if (render_targets[i].id == id) {
        render_targets[i].mipmapped = min_filter >= GL_NEAREST_MIPMAP_NEAREST && min_filter <= GL_LINEAR_MIPMAP_LINEAR;
        break;
    }
}

void g3p_texture_generate_mips(int32_t id) {
    if (id < 0 || id >= texture_count || !textures[id]) return;
    glBindTexture(GL_TEXTURE_2D, textures[id]);
    glGenerateMipmap(GL_TEXTURE_2D);
    for (int32_t i = 0; i < render_target_count; i++) if (render_targets[i].id == id) { render_targets[i].mipmapped = 1; break; }
}

static GLuint ensure_env_source_sampler(void) {
    if (!env_source_sampler) {
        glGenSamplers(1,&env_source_sampler);
        glSamplerParameteri(env_source_sampler,GL_TEXTURE_MIN_FILTER,GL_LINEAR);
        glSamplerParameteri(env_source_sampler,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
        glSamplerParameteri(env_source_sampler,GL_TEXTURE_WRAP_S,GL_REPEAT);
        glSamplerParameteri(env_source_sampler,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    }
    return env_source_sampler;
}

static GLuint ensure_env_sampler(void) {
    if (!env_sampler) {
        glGenSamplers(1,&env_sampler);
        glSamplerParameteri(env_sampler,GL_TEXTURE_MIN_FILTER,GL_LINEAR_MIPMAP_LINEAR);
        glSamplerParameteri(env_sampler,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
        glSamplerParameteri(env_sampler,GL_TEXTURE_WRAP_S,GL_REPEAT);
        glSamplerParameteri(env_sampler,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    }
    return env_sampler;
}

void g3p_texture_generate_env_mips(int32_t id) {
    if (id<0 || id>=texture_count || !textures[id]) return;
    if (texture_is_hdr[id] && !float_color_buffer_supported) return;
    if (env_prefilter_source_id==id && env_prefilter_texture) return;
    if (env_prefilter_texture) glDeleteTextures(1,&env_prefilter_texture);
    env_prefilter_texture=0; env_prefilter_source_id=-1; env_prefilter_max_lod=0;
    if (!env_prefilter_program) {
        const char *vs_src="#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}\n";
        const char *fs_src=
            "#version 300 es\nprecision highp float;precision highp int;\n"
            "uniform sampler2D u_source;uniform float u_roughness;uniform vec2 u_resolution;out vec4 color;\n"
            "uint reverse_bits(uint b){b=(b<<16)|(b>>16);b=((b&0x55555555u)<<1)|((b&0xAAAAAAAAu)>>1);b=((b&0x33333333u)<<2)|((b&0xCCCCCCCCu)>>2);b=((b&0x0F0F0F0Fu)<<4)|((b&0xF0F0F0F0u)>>4);b=((b&0x00FF00FFu)<<8)|((b&0xFF00FF00u)>>8);return b;}\n"
            "float radical_inverse(uint b){return float(reverse_bits(b))*2.3283064365386963e-10;}\n"
            "vec2 env_uv(vec3 d){return vec2(atan(d.z,d.x)/6.28318530718+0.5,acos(clamp(d.y,-1.0,1.0))/3.14159265359);}\n"
            "vec3 importance_ggx(vec2 xi,vec3 n,float rough){float a=rough*rough;float phi=6.28318530718*xi.x;float ct=sqrt((1.0-xi.y)/(1.0+(a*a-1.0)*xi.y));float st=sqrt(max(0.0,1.0-ct*ct));vec3 h=vec3(cos(phi)*st,sin(phi)*st,ct);vec3 up=abs(n.y)<0.999?vec3(0.0,1.0,0.0):vec3(1.0,0.0,0.0);vec3 t=normalize(cross(up,n));vec3 b=cross(n,t);return normalize(t*h.x+b*h.y+n*h.z);}\n"
            "void main(){vec2 uv=gl_FragCoord.xy/u_resolution;float phi=(uv.x-0.5)*6.28318530718;float theta=uv.y*3.14159265359;vec3 n=vec3(sin(theta)*cos(phi),cos(theta),sin(theta)*sin(phi));if(u_roughness<0.001){color=textureLod(u_source,uv,0.0);return;}vec3 sum=vec3(0.0);float weight=0.0;const uint SAMPLES=32u;for(uint i=0u;i<SAMPLES;i++){vec2 xi=vec2((float(i)+0.5)/float(SAMPLES),radical_inverse(i));vec3 h=importance_ggx(xi,n,u_roughness);vec3 l=reflect(-n,h);float nl=max(dot(n,l),0.0);if(nl>0.0){sum+=textureLod(u_source,env_uv(l),0.0).rgb*nl;weight+=nl;}}color=vec4(sum/max(weight,1e-6),1.0);}\n";
        GLuint vs=compile_shader(GL_VERTEX_SHADER,vs_src,"environment prefilter vertex");
        GLuint fs=compile_shader(GL_FRAGMENT_SHADER,fs_src,"environment prefilter fragment");
        if (!vs || !fs) { if(vs)glDeleteShader(vs);if(fs)glDeleteShader(fs);return; }
        GLuint program=glCreateProgram(); glAttachShader(program,vs);glAttachShader(program,fs);glLinkProgram(program);
        glDeleteShader(vs);glDeleteShader(fs);GLint linked=0;glGetProgramiv(program,GL_LINK_STATUS,&linked);
        if(!linked){glDeleteProgram(program);report("Could not link environment prefilter shader.");return;}
        env_prefilter_program=program;
        env_prefilter_source=glGetUniformLocation(program,"u_source");
        env_prefilter_roughness=glGetUniformLocation(program,"u_roughness");
        env_prefilter_resolution=glGetUniformLocation(program,"u_resolution");
        glGenFramebuffers(1,&env_prefilter_fbo);glGenVertexArrays(1,&env_prefilter_vao);
    }
    GLint width=texture_widths[id],height=texture_heights[id];
    if(width<=0 || height<=0) return;
    int levels=1,w=width,h=height;
    while((w>1||h>1)&&levels<32){w=w>1?w/2:1;h=h>1?h/2:1;levels++;}
    glActiveTexture(GL_TEXTURE1);
    glGenTextures(1,&env_prefilter_texture);glBindTexture(GL_TEXTURE_2D,env_prefilter_texture);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_LINEAR_MIPMAP_LINEAR);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_S,GL_REPEAT);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    w=width;h=height;
    glDisable(GL_DEPTH_TEST);glDisable(GL_CULL_FACE);glDisable(GL_BLEND);
    glBindFramebuffer(GL_FRAMEBUFFER,env_prefilter_fbo);glUseProgram(env_prefilter_program);
    glActiveTexture(GL_TEXTURE0);glBindTexture(GL_TEXTURE_2D,textures[id]);glBindSampler(0,ensure_env_source_sampler());
    glUniform1i(env_prefilter_source,0);glBindVertexArray(env_prefilter_vao);
    for(int level=0;level<levels;level++){
        glActiveTexture(GL_TEXTURE1); /* Allocate the destination, preserving source unit 0. */
        glTexImage2D(GL_TEXTURE_2D,level,texture_is_hdr[id]?GL_RGBA16F:GL_RGBA8,w,h,0,GL_RGBA,texture_is_hdr[id]?GL_FLOAT:GL_UNSIGNED_BYTE,NULL);
        glFramebufferTexture2D(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,env_prefilter_texture,level);
        GLenum color_attachment=GL_COLOR_ATTACHMENT0;glDrawBuffers(1,&color_attachment);glReadBuffer(GL_COLOR_ATTACHMENT0);
        if(glCheckFramebufferStatus(GL_FRAMEBUFFER)!=GL_FRAMEBUFFER_COMPLETE){
            glBindFramebuffer(GL_FRAMEBUFFER,0);glBindSampler(0,0);glDeleteTextures(1,&env_prefilter_texture);env_prefilter_texture=0;
            glEnable(GL_DEPTH_TEST);glEnable(GL_CULL_FACE);return;
        }
        glActiveTexture(GL_TEXTURE0);
        glViewport(0,0,w,h);glUniform1f(env_prefilter_roughness,levels>1?(float)level/(float)(levels-1):0.0f);
        glUniform2f(env_prefilter_resolution,(float)w,(float)h);glDrawArrays(GL_TRIANGLES,0,3);
        w=w>1?w/2:1;h=h>1?h/2:1;
    }
    glBindVertexArray(0);glBindFramebuffer(GL_FRAMEBUFFER,0);glBindSampler(0,0);glBindTexture(GL_TEXTURE_2D,0);
    glEnable(GL_DEPTH_TEST);glEnable(GL_CULL_FACE);
    env_prefilter_source_id=id;env_prefilter_max_lod=levels-1;
}

EMSCRIPTEN_KEEPALIVE void g3_host_texture_filter(int32_t id, int32_t min_filter, int32_t mag_filter) {
    g3p_texture_filter(id, min_filter, mag_filter);
}

EMSCRIPTEN_KEEPALIVE void g3_host_texture_wrap(int32_t id, int32_t wrap_u, int32_t wrap_v) {
    g3p_texture_wrap(id, wrap_u, wrap_v);
}

/* Browser hosts may replace an already allocated texture with decoded RGBA. */
EMSCRIPTEN_KEEPALIVE void g3_host_texture(int32_t id, const uint8_t *pixels, int32_t width, int32_t height) {
    if (width <= 0 || height <= 0 || !pixels) return;
    g3_u8_slice s = { pixels, (int64_t)width * height * 4 };
    g3p_upload_texture(id, s, width, height);
}

EMSCRIPTEN_KEEPALIVE void g3_host_texture_srgb(int32_t id, const uint8_t *pixels, int32_t width, int32_t height) {
    if (width <= 0 || height <= 0 || !pixels) return;
    g3_u8_slice s = { pixels, (int64_t)width * height * 4 };
    g3p_upload_texture_srgb(id, s, width, height);
}

EMSCRIPTEN_KEEPALIVE void g3_host_texture_hdr(int32_t id, const float *pixels, int32_t width, int32_t height) {
    if (width <= 0 || height <= 0 || !pixels) return;
    g3_f32_slice s = { pixels, (int64_t)width * height * 4 };
    g3p_upload_texture_hdr(id, s, width, height);
}

void g3p_release_texture(int32_t id) {
    if (id < 0 || id >= texture_count) return;
    cached_material_valid = 0;
    if (env_prefilter_source_id==id) {
        if (env_prefilter_texture) glDeleteTextures(1,&env_prefilter_texture);
        env_prefilter_texture=0;env_prefilter_source_id=-1;env_prefilter_max_lod=0;
    }
    glDeleteTextures(1, &textures[id]);
    for (int32_t i = 0; i < render_target_count; i++) if (render_targets[i].id == id) {
        glDeleteRenderbuffers(1, &render_targets[i].depth);
        glDeleteFramebuffers(1, &render_targets[i].fbo);
        render_targets[i] = render_targets[--render_target_count];
        break;
    }
    textures[id] = 0;
    texture_widths[id]=texture_heights[id]=0;
    texture_is_hdr[id]=0;
}

static int item_samples_texture(const g3_draw_item *it, int32_t id) {
    return it->texture == id || it->metallic_roughness_texture == id || it->normal_texture == id ||
           it->occlusion_texture == id || it->emissive_texture == id || it->specular_texture == id ||
           it->specular_color_texture == id || it->clearcoat_texture == id ||
           it->clearcoat_roughness_texture == id || it->clearcoat_normal_texture == id ||
           it->sheen_color_texture == id || it->sheen_roughness_texture == id || it->anisotropy_texture == id;
}

/* --- a frame --- */

static float encode_srgb_channel(float value) {
    value = fmaxf(value, 0.0f);
    return value <= 0.0031308f ? value * 12.92f : 1.055f * powf(value, 1.0f / 2.4f) - 0.055f;
}

/* What every item of this frame shares. */
static void bind_view(const g3_view_state *view) {
    upload_matrix4(shader.view_proj, 1, GL_FALSE, view->view_proj.m);
    upload_matrix4(shader.view, 1, GL_FALSE, view->view.m);
    if (shader.fast_unlit) {
        if (!shader.no_fog) {
            glUniform3f(shader.eye, view->eye.x, view->eye.y, view->eye.z);
            glUniform4f(shader.fog, view->fog.x, view->fog.y, view->fog.z, view->fog.w);
        }
        glUniform1i(shader.tone_map_inline, tone_map_inline_frame);
        glUniform1f(shader.exposure_inline, view->params.w);
        glUniform1i(shader.srgb_output, output_srgb_inline_frame);
        return;
    }
    glUniform3f(shader.eye, view->eye.x, view->eye.y, view->eye.z);
    glUniform4f(shader.view_direction, view->view_direction.x, view->view_direction.y, view->view_direction.z, view->view_direction.w);
    glUniform3f(shader.light_dir, view->light_dir.x, view->light_dir.y, view->light_dir.z);
    glUniform3f(shader.light_color, view->light_color.x, view->light_color.y,
                view->light_color.z);
    glUniform4f(shader.ambient, view->ambient.x, view->ambient.y, view->ambient.z,
                view->ambient.w);
    glUniform4f(shader.fog, view->fog.x, view->fog.y, view->fog.z, view->fog.w);
    glUniform1i(shader.tone_map_inline,tone_map_inline_frame);
    glUniform1f(shader.exposure_inline,view->params.w);
    glUniform1i(shader.srgb_output,output_srgb_inline_frame);
    glUniform4f(shader.env_sky, view->env_sky.x, view->env_sky.y, view->env_sky.z, view->env_sky.w);
    glUniform4f(shader.env_ground, view->env_ground.x, view->env_ground.y, view->env_ground.z, view->env_ground.w);
    int env = view->environment_texture;
    int has_env = env >= 0 && env < texture_count && textures[env];
    int has_prefilter = has_env && env_prefilter_source_id == env && env_prefilter_texture;
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, has_env ? (has_prefilter ? env_prefilter_texture : textures[env]) : 0);
    glBindSampler(0, has_prefilter ? ensure_env_sampler() : ensure_env_source_sampler());
    glUniform1i(shader.env_map, 0);
    glUniform1i(shader.env_map_enabled, has_env);
    glUniform1f(shader.env_map_intensity, view->environment_intensity);
    glUniform1f(shader.env_map_max_lod, has_prefilter ? (float)env_prefilter_max_lod : 0.0f);
    glUniform2f(shader.env_rotation, view->env_rotation.x, view->env_rotation.y);
    glActiveTexture(GL_TEXTURE1);
    glBindTexture(GL_TEXTURE_2D, shadow_texture);
    glUniform1i(shader.shadow_map, 1);
    upload_matrix4(shader.shadow_matrix, 1, GL_FALSE, view->shadow_view_proj.m);
    glUniform4f(shader.shadow_params, shadow_texture ? view->shadow_params.x : 0.0f, view->shadow_params.y, view->shadow_params.z, 0.0f);
    glUniform1f(shader.shadow_resolution, (float)shadow_map_size);
    for (int s = 0; s < 2; s++) {
        glActiveTexture(GL_TEXTURE2 + s);
        glBindTexture(GL_TEXTURE_CUBE_MAP, point_shadow_textures[s]);
        glUniform1i(shader.point_shadow_maps[s], 2 + s);
    }
    upload_matrix4(shader.point_shadow_matrices, 12, GL_FALSE, view->point_shadow_view_proj[0].m);
    glUniform1iv(shader.point_shadow_indices[0], 2, view->point_shadow_light_index);
    glUniform4fv(shader.point_shadow_params[0], 2, &view->point_shadow_params[0].x);
    for (int s = 0; s < 2; s++) {
        glActiveTexture(GL_TEXTURE4 + s);
        glBindTexture(GL_TEXTURE_2D, spot_shadow_textures[s]);
        glUniform1i(shader.spot_shadow_maps[s], 4 + s);
    }
    upload_matrix4(shader.spot_shadow_matrices[0], 2, GL_FALSE, view->spot_shadow_view_proj[0].m);
    glUniform1iv(shader.spot_shadow_indices[0], 2, view->spot_shadow_light_index);
    glUniform4fv(shader.spot_shadow_params[0], 2, &view->spot_shadow_params[0].x);
    glActiveTexture(GL_TEXTURE6);
    glBindTexture(GL_TEXTURE_2D,brdf_lut_texture);
    glUniform1i(shader.brdf_lut,6);
    int count = view->light_count < 0 ? 0 : view->light_count > 8 ? 8 : view->light_count;
    glUniform1i(shader.light_count, count);
    for (int i = 0; i < count; i++) {
        const g3_light *l = &view->lights[i];
        glUniform4f(shader.light_position[i], l->position.x, l->position.y, l->position.z, l->position.w);
        glUniform4f(shader.light_direction[i], l->direction.x, l->direction.y, l->direction.z, l->direction.w);
        glUniform4f(shader.light_color_extra[i], l->color.x, l->color.y, l->color.z, l->color.w);
        glUniform1f(shader.light_inner[i], l->inner);
        glUniform1f(shader.light_attenuation[i], l->attenuation);
    }
}

static int ensure_shadow_map(void) {
    if (shadow_program && shadow_fbo && shadow_texture && allocated_shadow_size == shadow_map_size) return 1;
    const char *vs_src =
        "#version 300 es\n"
        "layout(location=0) in vec3 a_pos; layout(location=2) in vec4 a_uv01; layout(location=7) in vec4 a_color; layout(location=8) in vec4 a_uv45; layout(location=9) in vec4 a_uv67; layout(location=14) in vec4 a_uv23;\n"
        "layout(location=3) in vec4 a_joints0; layout(location=4) in vec4 a_weights0;\n"
        "layout(location=5) in vec4 a_joints1; layout(location=6) in vec4 a_weights1;\n"
        "layout(location=11) in vec4 a_instance_model_row0; layout(location=12) in vec4 a_instance_model_row1; layout(location=13) in vec4 a_instance_model_row2;\n"
        "uniform mat4 u_light; uniform mat4 u_model; uniform bool u_instanced; uniform bool u_skin_enabled;\n"
        "uniform bool u_morph_enabled; uniform sampler2D u_morph_positions; uniform sampler2D u_morph_weights; uniform int u_morph_target_count;\n"
        "uniform sampler2D u_joint_palette; uniform int u_joint_count; out vec2 v_uv; out vec2 v_uv1; out vec2 v_uv2; out vec2 v_uv3; out vec2 v_uv4; out vec2 v_uv5; out vec2 v_uv6; out vec2 v_uv7; out float v_color_alpha;\n"
        "mat4 joint_matrix(float j) { int i=clamp(int(j+0.5),0,u_joint_count-1);\n"
        "return mat4(texelFetch(u_joint_palette,ivec2(0,i),0),texelFetch(u_joint_palette,ivec2(1,i),0),\n"
        "texelFetch(u_joint_palette,ivec2(2,i),0),texelFetch(u_joint_palette,ivec2(3,i),0)); }\n"
        "void main() { vec4 p=vec4(a_pos,1.0); if(u_morph_enabled) { for(int i=0;i<u_morph_target_count;i++){float w=texelFetch(u_morph_weights,ivec2(i,0),0).r;if(w!=0.0)p.xyz+=texelFetch(u_morph_positions,ivec2(gl_VertexID,i),0).rgb*w;} } if(u_skin_enabled&&u_joint_count>0) {\n"
        "mat4 s=mat4(0.0); float t=0.0;\n"
        "for(int i=0;i<4;i++){float w=a_weights0[i];if(w>0.0){s+=joint_matrix(a_joints0[i])*w;t+=w;}}\n"
        "for(int i=0;i<4;i++){float w=a_weights1[i];if(w>0.0){s+=joint_matrix(a_joints1[i])*w;t+=w;}}\n"
        "if(t>0.0)p=s*p/t;} mat4 instance_model=mat4(vec4(a_instance_model_row0.x,a_instance_model_row1.x,a_instance_model_row2.x,0.0),vec4(a_instance_model_row0.y,a_instance_model_row1.y,a_instance_model_row2.y,0.0),vec4(a_instance_model_row0.z,a_instance_model_row1.z,a_instance_model_row2.z,0.0),vec4(a_instance_model_row0.w,a_instance_model_row1.w,a_instance_model_row2.w,1.0)); v_uv=a_uv01.xy; v_uv1=a_uv01.zw; v_uv2=a_uv23.xy; v_uv3=a_uv23.zw; v_uv4=a_uv45.xy; v_uv5=a_uv45.zw; v_uv6=a_uv67.xy; v_uv7=a_uv67.zw; v_color_alpha=a_color.a; gl_Position=u_light*(u_instanced?instance_model:u_model)*p; }\n";
    const char *fs_src = "#version 300 es\nprecision highp float;\nin vec2 v_uv;in vec2 v_uv1;in vec2 v_uv2;in vec2 v_uv3;in vec2 v_uv4;in vec2 v_uv5;in vec2 v_uv6;in vec2 v_uv7;in float v_color_alpha;\nuniform bool u_mask;\nuniform bool u_textured;\nuniform sampler2D u_tex;\nuniform float u_alpha;\nuniform float u_cutoff;\nuniform vec4 u_uv_transform;\nuniform float u_uv_rotation;uniform int u_uv_set;\nvec2 material_uv(){vec2 coord=u_uv_set==7?v_uv7:u_uv_set==6?v_uv6:u_uv_set==5?v_uv5:u_uv_set==4?v_uv4:u_uv_set==3?v_uv3:u_uv_set==2?v_uv2:u_uv_set==1?v_uv1:v_uv;vec2 scaled=coord*u_uv_transform.zw;float c=cos(u_uv_rotation),s=sin(u_uv_rotation);return u_uv_transform.xy+vec2(c*scaled.x-s*scaled.y,s*scaled.x+c*scaled.y);}\nvoid main(){if(u_mask && u_alpha*v_color_alpha*(u_textured ? texture(u_tex,material_uv()).a : 1.0)<u_cutoff) discard;}\n";
    GLuint vs = compile_shader(GL_VERTEX_SHADER, vs_src, "shadow vertex");
    GLuint fs = compile_shader(GL_FRAGMENT_SHADER, fs_src, "shadow fragment");
    if (!vs || !fs) { if (vs) glDeleteShader(vs); if (fs) glDeleteShader(fs); return 0; }
    GLuint program = glCreateProgram();
    glAttachShader(program, vs); glAttachShader(program, fs); glLinkProgram(program);
    glDeleteShader(vs); glDeleteShader(fs);
    GLint linked = 0; glGetProgramiv(program, GL_LINK_STATUS, &linked);
    if (!linked) { glDeleteProgram(program); report("Could not link shadow shader."); return 0; }
    glGenTextures(1, &shadow_texture);
    glBindTexture(GL_TEXTURE_2D, shadow_texture);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_DEPTH_COMPONENT24, shadow_map_size, shadow_map_size, 0, GL_DEPTH_COMPONENT, GL_UNSIGNED_INT, NULL);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glGenFramebuffers(1, &shadow_fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, shadow_fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, shadow_texture, 0);
    GLenum none = GL_NONE;
    glDrawBuffers(1, &none);
    glReadBuffer(GL_NONE);
    GLenum status = glCheckFramebufferStatus(GL_FRAMEBUFFER);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    if (status != GL_FRAMEBUFFER_COMPLETE) {
        glDeleteProgram(program); glDeleteFramebuffers(1, &shadow_fbo); glDeleteTextures(1, &shadow_texture);
        shadow_fbo = shadow_texture = 0; report("Could not create shadow framebuffer."); return 0;
    }
    shadow_program = program;
    shadow_light_matrix = glGetUniformLocation(program, "u_light");
    shadow_model_matrix = glGetUniformLocation(program, "u_model");
    shadow_instanced = glGetUniformLocation(program, "u_instanced");
    shadow_mask = glGetUniformLocation(program, "u_mask");
    shadow_cutoff = glGetUniformLocation(program, "u_cutoff");
    shadow_alpha = glGetUniformLocation(program, "u_alpha");
    shadow_tex = glGetUniformLocation(program, "u_tex");
    shadow_textured = glGetUniformLocation(program, "u_textured");
    shadow_uv_transform = glGetUniformLocation(program, "u_uv_transform");
    shadow_uv_rotation = glGetUniformLocation(program, "u_uv_rotation");
    shadow_uv_set = glGetUniformLocation(program, "u_uv_set");
    shadow_skin_enabled = glGetUniformLocation(program, "u_skin_enabled");
    shadow_joint_palette = glGetUniformLocation(program, "u_joint_palette");
    shadow_joint_count = glGetUniformLocation(program, "u_joint_count");
    shadow_morph_enabled = glGetUniformLocation(program, "u_morph_enabled");
    shadow_morph_positions = glGetUniformLocation(program, "u_morph_positions");
    shadow_morph_weights = glGetUniformLocation(program, "u_morph_weights");
    shadow_morph_target_count = glGetUniformLocation(program, "u_morph_target_count");
    allocated_shadow_size = shadow_map_size;
    return 1;
}

static void bind_shadow_skin(const web_mesh *m) {
    glUniform1i(shadow_skin_enabled, m->joint_count > 0 && m->joint_texture != 0);
    glUniform1i(shadow_joint_count, m->joint_count);
    glUniform1i(shadow_joint_palette, 10);
    glActiveTexture(GL_TEXTURE10);
    glBindTexture(GL_TEXTURE_2D, m->joint_texture);
}

static void bind_shadow_morph(const web_mesh *m) {
    int enabled = m->morph_target_count > 0 && m->morph_position_texture && m->morph_weight_texture;
    glUniform1i(shadow_morph_enabled, enabled);
    glUniform1i(shadow_morph_target_count, enabled ? m->morph_target_count : 0);
    glUniform1i(shadow_morph_positions, 11);
    glActiveTexture(GL_TEXTURE11);
    glBindTexture(GL_TEXTURE_2D, enabled ? m->morph_position_texture : 0);
    glUniform1i(shadow_morph_weights, 13);
    glActiveTexture(GL_TEXTURE13);
    glBindTexture(GL_TEXTURE_2D, enabled ? m->morph_weight_texture : 0);
}

static int shadow_run_length(g3_draw_item_slice items, int64_t first) {
    const g3_draw_item *head = &items.data[first];
    int32_t count = 1;
    while (first + count < items.len &&
           shadow_compatible(head, &items.data[first + count])) count++;
    return count;
}

static void draw_shadow_run(g3_draw_item_slice items, int64_t first, int32_t count) {
    const g3_draw_item *it = &items.data[first];
    web_mesh *m = &meshes[it->mesh];
    if (it->double_sided) glDisable(GL_CULL_FACE); else glEnable(GL_CULL_FACE);
    glUniform1i(shadow_instanced, count > 1);
    if (count == 1) upload_matrix4(shadow_model_matrix, 1, GL_FALSE, it->model.m);
    int textured = it->texture >= 0 && it->texture < texture_count && textures[it->texture];
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, textured ? textures[it->texture] : 0);
    glUniform1i(shadow_tex, 0);
    glUniform1i(shadow_textured, textured);
    glUniform1i(shadow_mask, it->alpha_mode == 1);
    glUniform1f(shadow_alpha, it->color.w);
    glUniform1f(shadow_cutoff, it->alpha_cutoff);
    glUniform4f(shadow_uv_transform, it->base_color_uv.offset.x, it->base_color_uv.offset.y,
                it->base_color_uv.scale.x, it->base_color_uv.scale.y);
    glUniform1f(shadow_uv_rotation, it->base_color_uv.rotation);
    glUniform1i(shadow_uv_set, it->base_color_uv.texcoord);
    bind_shadow_skin(m);
    bind_shadow_morph(m);
    glBindVertexArray(m->vao);
    if (count > 1 && upload_instance_data(items, first, count)) {
        bind_instance_attributes(m);
        glDrawElementsInstanced(GL_TRIANGLES, m->count, GL_UNSIGNED_INT, 0, count);
    } else {
        clear_instance_attributes(m);
        glUniform1i(shadow_instanced, 0);
        if (count > 1) upload_matrix4(shadow_model_matrix, 1, GL_FALSE, it->model.m);
        glDrawElements(GL_TRIANGLES, m->count, GL_UNSIGNED_INT, 0);
    }
}

static int ensure_point_shadow_map(int slot) {
    if (point_shadow_textures[slot]) return 1;
    if (!ensure_shadow_map()) return 0;
    glGenTextures(1, &point_shadow_textures[slot]);
    glBindTexture(GL_TEXTURE_CUBE_MAP, point_shadow_textures[slot]);
    for (int face=0; face<6; face++)
        glTexImage2D(GL_TEXTURE_CUBE_MAP_POSITIVE_X+face,0,GL_DEPTH_COMPONENT24,shadow_map_size,shadow_map_size,0,GL_DEPTH_COMPONENT,GL_UNSIGNED_INT,NULL);
    glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_MIN_FILTER,GL_NEAREST);
    glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
    glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_WRAP_R,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_COMPARE_MODE,GL_COMPARE_REF_TO_TEXTURE);
    glTexParameteri(GL_TEXTURE_CUBE_MAP,GL_TEXTURE_COMPARE_FUNC,GL_LEQUAL);
    if (glGetError() != GL_NO_ERROR) { glDeleteTextures(1,&point_shadow_textures[slot]); point_shadow_textures[slot]=0; return 0; }
    return 1;
}

static int ensure_spot_shadow_map(int slot) {
    if (spot_shadow_textures[slot]) return 1;
    if (!ensure_shadow_map()) return 0;
    glGenTextures(1,&spot_shadow_textures[slot]);
    glBindTexture(GL_TEXTURE_2D,spot_shadow_textures[slot]);
    glTexImage2D(GL_TEXTURE_2D,0,GL_DEPTH_COMPONENT24,shadow_map_size,shadow_map_size,0,GL_DEPTH_COMPONENT,GL_UNSIGNED_INT,NULL);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MIN_FILTER,GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_MAG_FILTER,GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_S,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_WRAP_T,GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_COMPARE_MODE,GL_COMPARE_REF_TO_TEXTURE);
    glTexParameteri(GL_TEXTURE_2D,GL_TEXTURE_COMPARE_FUNC,GL_LEQUAL);
    if (glGetError()!=GL_NO_ERROR) { glDeleteTextures(1,&spot_shadow_textures[slot]); spot_shadow_textures[slot]=0; return 0; }
    return 1;
}

static void render_shadow_map(g3_draw_item_slice items, const g3_view_state *view, const g3_mat4 *light_matrix, GLuint depth_texture) {
    glBindFramebuffer(GL_FRAMEBUFFER, shadow_fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_TEXTURE_2D, depth_texture, 0);
    glViewport(0, 0, shadow_map_size, shadow_map_size);
    glDepthMask(GL_TRUE); glDisable(GL_BLEND); glClear(GL_DEPTH_BUFFER_BIT);
    glUseProgram(shadow_program);
    upload_matrix4(shadow_light_matrix, 1, GL_FALSE, light_matrix->m);
    for (int64_t i = 0; i < items.len;) {
        const g3_draw_item *it = &items.data[i];
        if (it->params.w > 0.5f || it->mesh < 0 || it->mesh >= mesh_count) { i++; continue; }
        const web_mesh *m = &meshes[it->mesh];
        if (!m->vao || !m->count) { i++; continue; }
        int32_t count = shadow_run_length(items, i);
        draw_shadow_run(items, i, count);
        i += count;
    }
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
}

static void render_point_shadow_slot(g3_draw_item_slice items, const g3_view_state *view, int slot) {
    if (!ensure_point_shadow_map(slot)) return;
    glBindFramebuffer(GL_FRAMEBUFFER,shadow_fbo); glViewport(0,0,shadow_map_size,shadow_map_size);
    glDepthMask(GL_TRUE); glDisable(GL_BLEND); glUseProgram(shadow_program);
    for (int face=0; face<6; face++) {
        glFramebufferTexture2D(GL_FRAMEBUFFER,GL_DEPTH_ATTACHMENT,GL_TEXTURE_CUBE_MAP_POSITIVE_X+face,point_shadow_textures[slot],0);
        glClear(GL_DEPTH_BUFFER_BIT);
        upload_matrix4(shadow_light_matrix,1,GL_FALSE,view->point_shadow_view_proj[slot*6+face].m);
        for (int64_t i=0; i<items.len;) {
            const g3_draw_item *it=&items.data[i];
            if (it->params.w>0.5f || it->mesh<0 || it->mesh>=mesh_count) { i++; continue; }
            const web_mesh *m=&meshes[it->mesh]; if (!m->vao || !m->count) { i++; continue; }
            int32_t count=shadow_run_length(items,i);
            draw_shadow_run(items,i,count);
            i+=count;
        }
    }
    glBindFramebuffer(GL_FRAMEBUFFER,0);
}

static int select_material_shader(const g3_draw_item *it) {
    active_raw = NULL;
    /* Raw shader ids select a complete user program; lit custom shaders and
       the standard program share the remaining id space below. */
    int raw_index = it->shader - RAW_SHADER_BASE;
    if (raw_index >= 0 && raw_index < RAW_SHADER_MAX && raw_programs[raw_index].active) {
        raw_program *rp = &raw_programs[raw_index];
        if (!rp->program && !build_raw_program(rp)) return 0;
        active_raw = rp;
        return 1;
    }
    /* A registered custom shader id selects the spliced lit program; an
       unknown or released id falls back to the standard program. Custom
       programs always run the lit path so the injected code sees lighting. */
    int custom = it->shader >= 0 && it->shader < 64 && material_shader_sources[it->shader].body != NULL;
    int shader_id = custom ? it->shader : -1;
    int fast_unlit = !custom && it->params.x > 0.5f && it->clearcoat.x == 0.0f &&
        it->mesh >= 0 && it->mesh < mesh_count &&
        meshes[it->mesh].joint_count == 0 && meshes[it->mesh].morph_target_count == 0;
    int no_fog = fast_unlit && !frame_fog_enabled;
    unsigned mask = 0; int units = 7;
    if (fast_unlit) {
        if (it->texture >= 0 && it->texture < texture_count && textures[it->texture]) mask |= 1u;
        if (it->emissive_texture >= 0 && it->emissive_texture < texture_count && textures[it->emissive_texture]) mask |= 1u << 4;
        units += (mask & 1u) != 0;
        units += (mask & (1u << 4)) != 0;
    } else {
        const int32_t ids[13] = { it->texture, it->metallic_roughness_texture,
            it->normal_texture, it->occlusion_texture, it->emissive_texture,
            it->specular_texture, it->specular_color_texture, it->clearcoat_texture,
            it->clearcoat_roughness_texture, it->clearcoat_normal_texture,
            it->sheen_color_texture, it->sheen_roughness_texture, it->anisotropy_texture };
        for (int i = 0; i < 13; i++)
            if (ids[i] >= 0 && ids[i] < texture_count && textures[ids[i]]) {
                mask |= 1u << i; units++;
            }
        if (custom) units++; /* u_lut reservation on custom programs */
    }
    if (units > fragment_texture_units) {
        report("This material exceeds the device's fragment texture budget (including lighting maps).");
        return 0;
    }
    for (int i = 0; i < 64; i++)
        if (shader_cache[i].program && shader_cache[i].texture_mask == mask &&
            shader_cache[i].fast_unlit == fast_unlit && shader_cache[i].no_fog == no_fog &&
            shader_cache[i].custom_id == shader_id) {
            shader = shader_cache[i]; return 1;
        }
    web_shader previous = shader;
    if (!build_program(mask, fast_unlit, no_fog,
                       custom ? material_shader_sources[it->shader].header : NULL,
                       custom ? material_shader_sources[it->shader].body : NULL,
                       custom ? material_shader_sources[it->shader].tail : NULL)) { shader = previous; return 0; }
    shader.custom_id = shader_id;
    unsigned slot = shader_cache_next++ % 64;
    if (shader_cache[slot].program) {
        glDeleteProgram(shader_cache[slot].program);
        cached_material_valid = 0;
    }
    shader_cache[slot] = shader;
    return 1;
}

/* Draw one compatible run, or one item when ordering/state prevents batching. */
static void draw_item(g3_draw_item_slice items, int64_t first, int32_t count) {
    const g3_draw_item *it = &items.data[first];
    if (it->mesh < 0 || it->mesh >= mesh_count) return;
    web_mesh *m = &meshes[it->mesh];
    if (!m->vao || m->count == 0) return;

    if (active_raw) { draw_raw_item(it, m); return; }

    if (it->double_sided) glDisable(GL_CULL_FACE); else glEnable(GL_CULL_FACE);

    if (it->params.w > 0.5f) {
        glEnable(GL_BLEND);
        glDepthMask(GL_FALSE);       /* blended: test depth, do not write it */
        if (it->alpha_mode == 3) glBlendFunc(GL_ONE, GL_ONE);
        else if (it->alpha_mode == 4) glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        else glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    } else {
        glDisable(GL_BLEND);
        glDepthMask(GL_TRUE);
    }
    upload_matrix4(shader.mvp, 1, GL_FALSE, it->mvp.m);
    upload_matrix4(shader.model, 1, GL_FALSE, it->model.m);
    if (!shader.fast_unlit) {
        float normal_matrix[9];
        g3_normal_matrix(&it->model, normal_matrix);
        glUniformMatrix3fv(shader.normal_matrix, 1, GL_FALSE, normal_matrix);
        /* Per-item light culling mask; varies independently of material
           state, so it uploads on every draw rather than inside the
           material-change block. Location is -1 on unlit programs. */
        glUniform1i(shader.light_mask, it->light_mask);
    }
    int update_material = !cached_material_valid || cached_material_program != shader.program ||
                          !scene_compatible(it, &cached_material_item);
    if (update_material) {
    if (shader.fast_unlit) {
        glUniform4f(shader.color, it->color.x, it->color.y, it->color.z, it->color.w);
        glUniform4f(shader.emissive, it->emissive.x, it->emissive.y, it->emissive.z, it->emissive.w);
        glUniform1i(shader.alpha_mode, it->alpha_mode);
        glUniform1f(shader.alpha_cutoff, it->alpha_cutoff);
        const g3_uv_transform *uv = &it->base_color_uv;
        glUniform4f(shader.uv_transform[0], uv->offset.x, uv->offset.y, uv->scale.x, uv->scale.y);
        glUniform1f(shader.uv_rotation[0], uv->rotation);
        glUniform1i(shader.uv_set[0], uv->texcoord);
        uv = &it->emissive_uv;
        glUniform4f(shader.uv_transform[4], uv->offset.x, uv->offset.y, uv->scale.x, uv->scale.y);
        glUniform1f(shader.uv_rotation[4], uv->rotation);
        glUniform1i(shader.uv_set[4], uv->texcoord);
        int textured = it->texture >= 0 && it->texture < texture_count && textures[it->texture];
        glUniform1i(shader.textured, textured);
        if (shader.texture_units[0] >= 0) {
            glActiveTexture(GL_TEXTURE0 + shader.texture_units[0]);
            glBindTexture(GL_TEXTURE_2D, textured ? textures[it->texture] : 0);
            glUniform1i(shader.tex, shader.texture_units[0]);
        }
        int emissive_textured = it->emissive_texture >= 0 && it->emissive_texture < texture_count && textures[it->emissive_texture];
        glUniform1i(shader.emissive_textured, emissive_textured);
        if (shader.texture_units[4] >= 0) {
            glActiveTexture(GL_TEXTURE0 + shader.texture_units[4]);
            glBindTexture(GL_TEXTURE_2D, emissive_textured ? textures[it->emissive_texture] : 0);
            glUniform1i(shader.emissive_tex, shader.texture_units[4]);
        }
    } else {
    glUniform4f(shader.color, it->color.x, it->color.y, it->color.z, it->color.w);
    glUniform4f(shader.params, it->params.x, it->params.y, it->params.z, it->params.w);
    glUniform4f(shader.pbr, it->pbr.x, it->pbr.y, it->pbr.z, it->pbr.w);
    if (shader.custom_id >= 0) {
        /* user0 sits at an unaligned offset; copy like upload_matrix4 does. */
        float user[32];
        memcpy(user, &it->user0, sizeof(user));
        glUniform4fv(shader.user, 8, user);
        /* Custom programs reserve a unit for u_lut; bind the item's 3D
           texture when it is one, otherwise leave the unit empty and let
           u_lut_enabled tell the shader. */
        int32_t lut_id = it->lut_texture;
        int has_lut = lut_id >= 0 && lut_id < texture_count && textures[lut_id] && texture_is_3d[lut_id];
        glActiveTexture(GL_TEXTURE0 + shader.lut_unit);
        glBindTexture(GL_TEXTURE_3D, has_lut ? textures[lut_id] : 0);
        glUniform1i(shader.lut, shader.lut_unit);
        glUniform1f(shader.lut_enabled, has_lut ? 1.0f : 0.0f);
    }
    const g3_uv_transform *uv_transforms[13] = { &it->base_color_uv, &it->metallic_roughness_uv,
        &it->normal_uv, &it->occlusion_uv, &it->emissive_uv, &it->specular_uv, &it->specular_color_uv,
        &it->clearcoat_uv, &it->clearcoat_roughness_uv, &it->clearcoat_normal_uv,
        &it->sheen_color_uv, &it->sheen_roughness_uv, &it->anisotropy_uv };
    for (int uv = 0; uv < 13; uv++) {
        glUniform4f(shader.uv_transform[uv], uv_transforms[uv]->offset.x, uv_transforms[uv]->offset.y,
                    uv_transforms[uv]->scale.x, uv_transforms[uv]->scale.y);
        glUniform1f(shader.uv_rotation[uv], uv_transforms[uv]->rotation);
        glUniform1i(shader.uv_set[uv], uv_transforms[uv]->texcoord);
    }
    glUniform1i(shader.alpha_mode, it->alpha_mode);
    glUniform1f(shader.alpha_cutoff, it->alpha_cutoff);
    glUniform1i(shader.double_sided, it->double_sided);
    int textured = it->texture >= 0 && it->texture < texture_count && textures[it->texture];
    glUniform1i(shader.textured, textured);
    if (shader.texture_units[0] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[0]);
        glBindTexture(GL_TEXTURE_2D, textured ? textures[it->texture] : 0);
        glUniform1i(shader.tex, shader.texture_units[0]);
    }

    int mr_textured = it->metallic_roughness_texture >= 0 && it->metallic_roughness_texture < texture_count && textures[it->metallic_roughness_texture];
    if (shader.texture_units[1] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[1]);
        glBindTexture(GL_TEXTURE_2D, mr_textured ? textures[it->metallic_roughness_texture] : 0);
        glUniform1i(shader.mr_tex, shader.texture_units[1]);
    }
    glUniform1i(shader.mr_textured, mr_textured);

    /* Material maps use densely packed fragment units from this variant. */
    int normal_textured = it->normal_texture >= 0 && it->normal_texture < texture_count && textures[it->normal_texture];
    if (shader.texture_units[2] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[2]);
        glBindTexture(GL_TEXTURE_2D, normal_textured ? textures[it->normal_texture] : 0);
        glUniform1i(shader.normal_tex, shader.texture_units[2]);
    }
    glUniform1i(shader.normal_textured, normal_textured);
    glUniform1f(shader.normal_scale, it->normal_scale);

    int occlusion_textured = it->occlusion_texture >= 0 && it->occlusion_texture < texture_count && textures[it->occlusion_texture];
    if (shader.texture_units[3] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[3]);
        glBindTexture(GL_TEXTURE_2D, occlusion_textured ? textures[it->occlusion_texture] : 0);
        glUniform1i(shader.occlusion_tex, shader.texture_units[3]);
    }
    glUniform1i(shader.occlusion_textured, occlusion_textured);
    glUniform1f(shader.occlusion_strength, it->occlusion_strength);

    int emissive_textured = it->emissive_texture >= 0 && it->emissive_texture < texture_count && textures[it->emissive_texture];
    if (shader.texture_units[4] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[4]);
        glBindTexture(GL_TEXTURE_2D, emissive_textured ? textures[it->emissive_texture] : 0);
        glUniform1i(shader.emissive_tex, shader.texture_units[4]);
    }
    glUniform1i(shader.emissive_textured, emissive_textured);
    glUniform4f(shader.emissive, it->emissive.x, it->emissive.y, it->emissive.z, it->emissive.w);

    glUniform4f(shader.specular, it->specular.x, it->specular.y, it->specular.z, it->specular.w);
    glUniform4f(shader.clearcoat, it->clearcoat.x, it->clearcoat.y, 0.0f, 0.0f);
    glUniform1f(shader.material_environment, it->environment_intensity);
    int clearcoat_textured = it->clearcoat_texture >= 0 && it->clearcoat_texture < texture_count && textures[it->clearcoat_texture];
    if (shader.texture_units[7] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[7]);
        glBindTexture(GL_TEXTURE_2D, clearcoat_textured ? textures[it->clearcoat_texture] : 0);
        glUniform1i(shader.clearcoat_tex, shader.texture_units[7]);
    }
    glUniform1i(shader.clearcoat_textured, clearcoat_textured);
    int clearcoat_roughness_textured = it->clearcoat_roughness_texture >= 0 && it->clearcoat_roughness_texture < texture_count && textures[it->clearcoat_roughness_texture];
    if (shader.texture_units[8] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[8]);
        glBindTexture(GL_TEXTURE_2D, clearcoat_roughness_textured ? textures[it->clearcoat_roughness_texture] : 0);
        glUniform1i(shader.clearcoat_roughness_tex, shader.texture_units[8]);
    }
    glUniform1i(shader.clearcoat_roughness_textured, clearcoat_roughness_textured);
    int clearcoat_normal_textured = it->clearcoat_normal_texture >= 0 && it->clearcoat_normal_texture < texture_count && textures[it->clearcoat_normal_texture];
    if (shader.texture_units[9] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[9]);
        glBindTexture(GL_TEXTURE_2D, clearcoat_normal_textured ? textures[it->clearcoat_normal_texture] : 0);
        glUniform1i(shader.clearcoat_normal_tex, shader.texture_units[9]);
    }
    glUniform1i(shader.clearcoat_normal_textured, clearcoat_normal_textured);
    glUniform1f(shader.clearcoat_normal_scale, it->clearcoat_normal_scale);
    glUniform4f(shader.sheen, it->sheen.x, it->sheen.y, it->sheen.z, it->sheen.w);
    int sheen_color_textured = it->sheen_color_texture >= 0 && it->sheen_color_texture < texture_count && textures[it->sheen_color_texture];
    if (shader.texture_units[10] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[10]);
        glBindTexture(GL_TEXTURE_2D, sheen_color_textured ? textures[it->sheen_color_texture] : 0);
        glUniform1i(shader.sheen_color_tex, shader.texture_units[10]);
    }
    glUniform1i(shader.sheen_color_textured, sheen_color_textured);
    int sheen_roughness_textured = it->sheen_roughness_texture >= 0 && it->sheen_roughness_texture < texture_count && textures[it->sheen_roughness_texture];
    if (shader.texture_units[11] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[11]);
        glBindTexture(GL_TEXTURE_2D, sheen_roughness_textured ? textures[it->sheen_roughness_texture] : 0);
        glUniform1i(shader.sheen_roughness_tex, shader.texture_units[11]);
    }
    glUniform1i(shader.sheen_roughness_textured, sheen_roughness_textured);
    glUniform4f(shader.anisotropy, it->anisotropy.x, it->anisotropy.y, 0.0f, 0.0f);
    int anisotropy_textured = it->anisotropy_texture >= 0 && it->anisotropy_texture < texture_count && textures[it->anisotropy_texture];
    if (shader.texture_units[12] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[12]);
        glBindTexture(GL_TEXTURE_2D, anisotropy_textured ? textures[it->anisotropy_texture] : 0);
        glUniform1i(shader.anisotropy_tex, shader.texture_units[12]);
    }
    glUniform1i(shader.anisotropy_textured, anisotropy_textured);
    int specular_textured = it->specular_texture >= 0 && it->specular_texture < texture_count && textures[it->specular_texture];
    if (shader.texture_units[5] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[5]);
        glBindTexture(GL_TEXTURE_2D, specular_textured ? textures[it->specular_texture] : 0);
        glUniform1i(shader.specular_tex, shader.texture_units[5]);
    }
    glUniform1i(shader.specular_textured, specular_textured);
    int specular_color_textured = it->specular_color_texture >= 0 && it->specular_color_texture < texture_count && textures[it->specular_color_texture];
    if (shader.texture_units[6] >= 0) {
        glActiveTexture(GL_TEXTURE0 + shader.texture_units[6]);
        glBindTexture(GL_TEXTURE_2D, specular_color_textured ? textures[it->specular_color_texture] : 0);
        glUniform1i(shader.specular_color_tex, shader.texture_units[6]);
    }
    glUniform1i(shader.specular_color_textured, specular_color_textured);
    }
        cached_material_item = *it;
        cached_material_program = shader.program;
        cached_material_valid = 1;
    }

    if (!shader.fast_unlit) {
    glUniform1i(shader.skin_enabled, m->joint_count > 0 && m->joint_texture != 0);
    glUniform1i(shader.joint_count, m->joint_count);
    glUniform1i(shader.joint_palette, 24);
    glActiveTexture(GL_TEXTURE24);
    glBindTexture(GL_TEXTURE_2D, m->joint_texture);

    int morph_enabled = m->morph_target_count > 0 && m->morph_position_texture &&
                        m->morph_normal_texture && m->morph_tangent_texture && m->morph_weight_texture;
    glUniform1i(shader.morph_enabled, morph_enabled);
    glUniform1i(shader.morph_target_count, morph_enabled ? m->morph_target_count : 0);
    glUniform1i(shader.morph_positions, 25);
    glActiveTexture(GL_TEXTURE25);
    glBindTexture(GL_TEXTURE_2D, morph_enabled ? m->morph_position_texture : 0);
    glUniform1i(shader.morph_normals, 26);
    glActiveTexture(GL_TEXTURE26);
    glBindTexture(GL_TEXTURE_2D, morph_enabled ? m->morph_normal_texture : 0);
    glUniform1i(shader.morph_tangents, 27);
    glActiveTexture(GL_TEXTURE27);
    glBindTexture(GL_TEXTURE_2D, morph_enabled ? m->morph_tangent_texture : 0);
    glUniform1i(shader.morph_weights, 28);
    glActiveTexture(GL_TEXTURE28);
    glBindTexture(GL_TEXTURE_2D, morph_enabled ? m->morph_weight_texture : 0);
    }

    glBindVertexArray(m->vao);
    if (count > 1 && upload_instance_data(items, first, count)) {
        glUniform1i(shader.instanced, 1);
        bind_instance_attributes(m);
        glDrawElementsInstanced(GL_TRIANGLES, m->count, GL_UNSIGNED_INT, (const void *)0, count);
    } else {
        clear_instance_attributes(m);
        glUniform1i(shader.instanced, 0);
        glDrawElements(GL_TRIANGLES, m->count, GL_UNSIGNED_INT, (const void *)0);
    }
    scene_draw_calls++;
}

/* Once, after the first frame: a backend that draws nothing because of a
   driver complaint should say so rather than leave a blank canvas. */
static void report_first_gl_error(void) {
    if (checked_gl) return;
    checked_gl = 1;
    GLenum err = glGetError();
    if (err == GL_NO_ERROR) return;
    char msg[64];
    snprintf(msg, sizeof(msg), "WebGL error 0x%04x on the first frame", (unsigned)err);
    fprintf(stderr, "g3_web: %s\n", msg);
    report(msg);
}

/* An RGBA8 linear target keeps blending linear. Encode only the finished
   frame, including the clear colour, when writing to the browser canvas. */
static int ensure_output_target(int hdr) {
    if (!output_program) {
        const char *vs_src = "#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}\n";
        const char *fs_src = "#version 300 es\nprecision highp float;\nuniform sampler2D u_linear;uniform int u_tone_map,u_effect;uniform float u_exposure;uniform vec2 u_output_size;uniform bool u_encode_srgb,u_fxaa;out vec4 color;\nvec3 tone_map_color(vec3 x,int mode){x=max(x,vec3(0.0));if(mode==1)return x/(vec3(1.0)+x);if(mode==2)return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0);return x;}\nvec3 display_color(ivec2 p){vec3 c=texelFetch(u_linear,p,0).rgb;if(u_tone_map!=0)c=tone_map_color(c*u_exposure,u_tone_map);if(u_encode_srgb){vec3 lo=c*12.92;vec3 hi=1.055*pow(c,vec3(1.0/2.4))-0.055;c=mix(lo,hi,step(vec3(0.0031308),c));}return c;}\nfloat luma(vec3 c){return dot(c,vec3(0.299,0.587,0.114));}\nvoid main(){ivec2 size=textureSize(u_linear,0),p=clamp(ivec2(gl_FragCoord.xy*vec2(size)/u_output_size),ivec2(0),size-1);vec3 c=display_color(p);if(u_fxaa){vec3 l=display_color(clamp(p+ivec2(-1,0),ivec2(0),size-1)),r=display_color(clamp(p+ivec2(1,0),ivec2(0),size-1)),n=display_color(clamp(p+ivec2(0,-1),ivec2(0),size-1)),s=display_color(clamp(p+ivec2(0,1),ivec2(0),size-1));float lc=luma(c),ll=luma(l),lr=luma(r),ln=luma(n),ls=luma(s),lo=min(lc,min(min(ll,lr),min(ln,ls))),hi=max(lc,max(max(ll,lr),max(ln,ls)));if(hi-lo>=0.125){vec3 across=abs(lr-ll)>=abs(ls-ln)?0.5*(l+r):0.5*(n+s);c=0.5*(c+across);}}if(u_effect==1)c=vec3(luma(c));else if(u_effect==2)c=vec3(1.0)-c;color=vec4(c,1.0);}\n";
        GLuint vs = compile_shader(GL_VERTEX_SHADER, vs_src, "output vertex");
        GLuint fs = compile_shader(GL_FRAGMENT_SHADER, fs_src, "output fragment");
        if (!vs || !fs) { if (vs) glDeleteShader(vs); if (fs) glDeleteShader(fs); return 0; }
        GLuint program = glCreateProgram();
        glAttachShader(program, vs); glAttachShader(program, fs); glLinkProgram(program);
        glDeleteShader(vs); glDeleteShader(fs);
        GLint linked = 0; glGetProgramiv(program, GL_LINK_STATUS, &linked);
        if (!linked) { glDeleteProgram(program); report("Could not link output shader."); return 0; }
        output_program = program;
        output_sampler = glGetUniformLocation(program, "u_linear");
        output_tone_map = glGetUniformLocation(program,"u_tone_map");
        output_exposure = glGetUniformLocation(program,"u_exposure");
        output_encode_srgb = glGetUniformLocation(program,"u_encode_srgb");
        output_fxaa = glGetUniformLocation(program,"u_fxaa");
        output_effect = glGetUniformLocation(program,"u_effect");
        output_size = glGetUniformLocation(program,"u_output_size");
        glGenVertexArrays(1, &output_vao);
        glGenFramebuffers(1, &output_fbo);
        glGenTextures(1, &output_color);
        glGenRenderbuffers(1, &output_depth);
    }
    if (output_width != surf_w || output_height != surf_h || output_is_hdr != hdr) {
        glActiveTexture(GL_TEXTURE0);
        glBindTexture(GL_TEXTURE_2D, output_color);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
        glTexImage2D(GL_TEXTURE_2D, 0, hdr ? GL_RGBA16F : GL_RGBA8, surf_w, surf_h, 0, GL_RGBA, hdr ? GL_HALF_FLOAT : GL_UNSIGNED_BYTE, NULL);
        glBindRenderbuffer(GL_RENDERBUFFER, output_depth);
        glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT24, surf_w, surf_h);
        glBindFramebuffer(GL_FRAMEBUFFER, output_fbo);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, output_color, 0);
        glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER, output_depth);
        GLenum status = glCheckFramebufferStatus(GL_FRAMEBUFFER);
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        if (status != GL_FRAMEBUFFER_COMPLETE) { report("Could not create linear output framebuffer."); return 0; }
        output_width = surf_w; output_height = surf_h; output_is_hdr=hdr;
    }
    return 1;
}

static void present_output(const g3_view_state *view) {
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glViewport(0, 0, surf_w, surf_h);
    glDisable(GL_DEPTH_TEST); glDisable(GL_CULL_FACE); glDisable(GL_BLEND);
    glUseProgram(output_program);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, output_color);
    glUniform1i(output_sampler, 0);
    int tone_mode=(int)(view->params.z+0.5f);
    glUniform1i(output_tone_map,tone_map_inline_frame ? 0 : tone_mode);
    glUniform1f(output_exposure,view->params.w);
    glUniform1i(output_encode_srgb,view->params.y>0.5f);
    glUniform1i(output_fxaa,(view->post_process&1)!=0);
    glUniform1i(output_effect,0);
    glUniform2f(output_size,(float)surf_w,(float)surf_h);
    glBindVertexArray(output_vao);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glBindVertexArray(0);
    glEnable(GL_DEPTH_TEST); glEnable(GL_CULL_FACE);
}

uint8_t g3p_post_process(int32_t source, int32_t destination, int32_t effect) {
    web_render_target *target = NULL;
    for (int32_t i = 0; i < render_target_count; i++) if (render_targets[i].id == destination) { target = &render_targets[i]; break; }
    if (!ctx || source < 0 || source >= texture_count || destination == source || !textures[source] ||
        !target || effect < 0 || effect > 3 || !ensure_output_target(0)) return 0;
    glBindFramebuffer(GL_FRAMEBUFFER, target->fbo);
    glViewport(0, 0, texture_widths[destination], texture_heights[destination]);
    glDisable(GL_DEPTH_TEST); glDisable(GL_CULL_FACE); glDisable(GL_BLEND);
    glUseProgram(output_program);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, textures[source]);
    glUniform1i(output_sampler, 0);
    glUniform1i(output_tone_map, 0);
    glUniform1f(output_exposure, 1.0f);
    glUniform1i(output_encode_srgb, GL_FALSE);
    glUniform1i(output_fxaa, effect == 3);
    glUniform1i(output_effect, effect == 1 || effect == 2 ? effect : 0);
    glUniform2f(output_size, (float)texture_widths[destination], (float)texture_heights[destination]);
    glBindVertexArray(output_vao);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glBindVertexArray(0);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    if (target->mipmapped) {
        glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, textures[destination]);
        glGenerateMipmap(GL_TEXTURE_2D);
    }
    glViewport(0, 0, surf_w, surf_h);
    glEnable(GL_DEPTH_TEST); glEnable(GL_CULL_FACE);
    return glGetError() == GL_NO_ERROR;
}

uint8_t g3p_post_process_shader_create(int32_t id, g3_u8_slice body) {
    static const char prefix[] = "#version 300 es\nprecision highp float;in vec2 g3_uv;uniform sampler2D g3_source;out vec4 g3_color;void main(){vec2 uv=g3_uv;vec4 color=texture(g3_source,uv);\n";
    static const char suffix[] = "\ng3_color=vec4(color.rgb,1.0);}\n";
    if (!ctx || id < 0 || id >= 64 || !body.data || body.len <= 0 || body.len > 16384 || custom_post_shaders[id].program) return 0;
    for (int64_t i = 0; i < body.len; i++) if (body.data[i] == 0) return 0;
    size_t length = sizeof(prefix)-1 + (size_t)body.len + sizeof(suffix);
    char *fragment = malloc(length);
    if (!fragment) return 0;
    size_t at = 0;
    memcpy(fragment+at,prefix,sizeof(prefix)-1); at += sizeof(prefix)-1;
    memcpy(fragment+at,body.data,(size_t)body.len); at += (size_t)body.len;
    memcpy(fragment+at,suffix,sizeof(suffix));
    if (!custom_post_vertex) {
        const char *vs = "#version 300 es\nout vec2 g3_uv;void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);g3_uv=p;gl_Position=vec4(p*2.0-1.0,0.0,1.0);}\n";
        custom_post_vertex = compile_shader(GL_VERTEX_SHADER, vs, "custom post-process vertex");
        if (!custom_post_vertex) { free(fragment); return 0; }
    }
    GLuint fs = compile_shader(GL_FRAGMENT_SHADER, fragment, "custom post-process fragment");
    free(fragment);
    if (!fs) return 0;
    GLuint program = glCreateProgram();
    glAttachShader(program,custom_post_vertex); glAttachShader(program,fs); glLinkProgram(program); glDeleteShader(fs);
    GLint linked = 0; glGetProgramiv(program,GL_LINK_STATUS,&linked);
    if (!linked) {
        char log[2048]; glGetProgramInfoLog(program,(GLsizei)sizeof(log)-1,NULL,log);
        fprintf(stderr,"g3_web: custom post-process program did not link:\n%s\n",log);
        report(log); glDeleteProgram(program); return 0;
    }
    custom_post_shaders[id].program = program;
    custom_post_shaders[id].source = glGetUniformLocation(program,"g3_source");
    if (!custom_post_vao) glGenVertexArrays(1, &custom_post_vao);
    return 1;
}

void g3p_post_process_shader_release(int32_t id) {
    if (id < 0 || id >= 64 || !custom_post_shaders[id].program) return;
    glDeleteProgram(custom_post_shaders[id].program);
    custom_post_shaders[id] = (web_custom_post_shader){0};
}

/* Custom material fragment shaders keep their GLSL source so programs can be
   rebuilt lazily per texture-mask variant; ids are never reused, so a cached
   program for a released id simply becomes unreachable. */
static char *dup_glsl(g3_u8_slice s) {
    if (!s.data || s.len <= 0) return NULL;
    char *out = malloc((size_t)s.len + 1);
    if (!out) return NULL;
    memcpy(out, s.data, (size_t)s.len);
    out[s.len] = 0;
    return out;
}

uint8_t g3p_material_shader_create(int32_t id, g3_u8_slice header, g3_u8_slice body, g3_u8_slice tail) {
    if (id < 0 || id >= 64 || material_shader_sources[id].body || !body.data || body.len <= 0 ||
        header.len < 0 || tail.len < 0 || header.len + body.len + tail.len > 131072) return 0;
    for (int64_t i = 0; i < body.len; i++) if (body.data[i] == 0) return 0;
    for (int64_t i = 0; i < header.len; i++) if (header.data[i] == 0) return 0;
    for (int64_t i = 0; i < tail.len; i++) if (tail.data[i] == 0) return 0;
    char *h = header.len > 0 ? dup_glsl(header) : malloc(1);
    char *b = dup_glsl(body);
    char *t = tail.len > 0 ? dup_glsl(tail) : malloc(1);
    if (!h || !b || !t) { free(h); free(b); free(t); return 0; }
    if (header.len == 0) h[0] = 0;
    if (tail.len == 0) t[0] = 0;
    material_shader_sources[id].header = h;
    material_shader_sources[id].body = b;
    material_shader_sources[id].tail = t;
    return 1;
}

void g3p_material_shader_release(int32_t id) {
    if (id < 0 || id >= 64) return;
    free(material_shader_sources[id].header);
    free(material_shader_sources[id].body);
    free(material_shader_sources[id].tail);
    material_shader_sources[id] = (web_material_shader_source){0};
}

/* ---- raw shader programs ----

   User sources are GLSL ES 1.00 (attribute/varying/gl_FragColor), matching
   the three.js ShaderMaterial convention, so they compile verbatim. The
   prefix supplies the builtin uniform declarations and the small helpers
   the facade's #include replacements call. Standard attribute names are
   bound to the engine's vertex locations before linking; packed UV sets
   beyond `uv` and custom vertex attributes are not reachable. */

static const char RAW_VS_PREFIX[] =
    "precision highp float;\n"
    "attribute vec3 position;\n"
    "attribute vec3 normal;\n"
    "attribute vec2 uv;\n"
    "attribute vec3 color;\n"
    "attribute vec4 tangent;\n"
    "attribute vec4 _g3_uv01;\n"
    "attribute vec4 _g3_uv23;\n"
    "attribute vec4 _g3_uv45;\n"
    "attribute vec4 _g3_uv67;\n"
    "uniform mat4 modelMatrix;\n"
    "uniform mat4 modelViewMatrix;\n"
    "uniform mat4 projectionMatrix;\n"
    "uniform mat4 viewMatrix;\n"
    "uniform mat3 normalMatrix;\n"
    "uniform vec3 cameraPosition;\n";

/* GLSL ES 3.00 raw programs. three.js compiles every ShaderMaterial as
   300 es, so ES 1.00-style sources (attribute/varying/texture2D/gl_FragColor)
   are translated token by token, and the prefix declares only the standard
   builtins the source does not declare itself. Sources that are already
   written as 300 es (in/out, own fragment outputs) pass through unchanged. */

/* Is `name` used as an identifier in the source? */
static int raw_uses(const char *src, const char *name) {
    size_t n = strlen(name);
    for (const char *p = src; (p = strstr(p, name)); p += n) {
        if ((p > src && (isalnum((unsigned char)p[-1]) || p[-1] == '_')) ||
            (isalnum((unsigned char)p[n]) || p[n] == '_')) continue;
        return 1;
    }
    return 0;
}

/* Does the source declare `name` itself (in/attribute/uniform/layout in)? */
static int raw_declares(const char *src, const char *name) {
    size_t n = strlen(name);
    for (const char *p = src; (p = strstr(p, name)); p += n) {
        if ((p > src && (isalnum((unsigned char)p[-1]) || p[-1] == '_')) ||
            (isalnum((unsigned char)p[n]) || p[n] == '_')) continue;
        const char *line = p;
        while (line > src && line[-1] != '\n' && line[-1] != ';' && line[-1] != '{' && line[-1] != '}' &&
               line[-1] != ',' && line[-1] != ')') line--;
        while (*line == ' ' || *line == '\t') line++;
        if (!strncmp(line, "in ", 3) || !strncmp(line, "attribute ", 10) ||
            !strncmp(line, "uniform ", 8) || !strncmp(line, "layout", 6)) return 1;
    }
    return 0;
}

static char *raw_glsl3_translate(const char *src, int vertex, int *frag_color) {
    size_t n = strlen(src);
    char *out = malloc(n * 2 + 1);
    if (!out) return NULL;
    const char *p = src;
    if (!strncmp(p, "#version", 8)) { const char *nl = strchr(p, '\n'); if (nl) p = nl + 1; }
    size_t o = 0;
    while (*p) {
        if (isalpha((unsigned char)*p) || *p == '_') {
            const char *start = p;
            while (*p && (isalnum((unsigned char)*p) || *p == '_')) p++;
            size_t len = (size_t)(p - start);
            if (len == 9 && !strncmp(start, "attribute", 9)) { memcpy(out + o, "in", 2); o += 2; }
            else if (len == 7 && !strncmp(start, "varying", 7)) {
                if (vertex) { memcpy(out + o, "out", 3); o += 3; }
                else { memcpy(out + o, "in", 2); o += 2; }
            }
            else if (len == 9 && !strncmp(start, "texture2D", 9)) { memcpy(out + o, "texture", 7); o += 7; }
            else if (len == 12 && !strncmp(start, "gl_FragColor", 12)) {
                memcpy(out + o, "g3_frag_color", 13); o += 13; *frag_color = 1;
            }
            else { memcpy(out + o, start, len); o += len; }
        } else {
            out[o++] = *p++;
        }
    }
    out[o] = 0;
    return out;
}

static char *raw_glsl3_source(const char *user, int vertex, int frag_color) {
    size_t cap = strlen(user) + 4096;
    char *src = calloc(cap, 1);
    if (!src) return NULL;
    strcat(src, "#version 300 es\nprecision highp float;\nprecision highp int;\n");
    if (vertex) {
        static const char *const attrs[][2] = {
            { "position", "in vec3 position;\n" }, { "normal", "in vec3 normal;\n" },
            { "uv", "in vec2 uv;\n" }, { "color", "in vec3 color;\n" },
            { "tangent", "in vec4 tangent;\n" },
            { "_g3_uv01", "in vec4 _g3_uv01;\n" }, { "_g3_uv23", "in vec4 _g3_uv23;\n" },
            { "_g3_uv45", "in vec4 _g3_uv45;\n" }, { "_g3_uv67", "in vec4 _g3_uv67;\n" },
        };
        for (size_t i = 0; i < sizeof(attrs) / sizeof(attrs[0]); i++)
            if (raw_uses(user, attrs[i][0]) && !raw_declares(user, attrs[i][0])) strcat(src, attrs[i][1]);
        static const char *const builtins[][2] = {
            { "modelMatrix", "uniform mat4 modelMatrix;\n" },
            { "modelViewMatrix", "uniform mat4 modelViewMatrix;\n" },
            { "projectionMatrix", "uniform mat4 projectionMatrix;\n" },
            { "viewMatrix", "uniform mat4 viewMatrix;\n" },
            { "normalMatrix", "uniform mat3 normalMatrix;\n" },
            { "cameraPosition", "uniform vec3 cameraPosition;\n" },
        };
        for (size_t i = 0; i < sizeof(builtins) / sizeof(builtins[0]); i++)
            if (raw_uses(user, builtins[i][0]) && !raw_declares(user, builtins[i][0])) strcat(src, builtins[i][1]);
    } else {
        if (raw_uses(user, "cameraPosition") && !raw_declares(user, "cameraPosition")) strcat(src, "uniform vec3 cameraPosition;\n");
        strcat(src, "uniform float u_g3_tone_mode;\nuniform float u_g3_exposure;\nuniform float u_g3_output_srgb;\n");
        strcat(src, "vec3 g3_tone_map(vec3 x){x=max(x,vec3(0.0));int m=int(u_g3_tone_mode+0.5);if(m==0)return x;"
                    "x*=u_g3_exposure;if(m==1)return x/(vec3(1.0)+x);"
                    "if(m==2)return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0);return x;}\n"
                    "vec3 g3_encode_srgb(vec3 c){vec3 lo=c*12.92;vec3 hi=1.055*pow(max(c,vec3(0.0)),vec3(1.0/2.4))-0.055;"
                    "return mix(lo,hi,step(vec3(0.0031308),c));}\n");
        if (frag_color) strcat(src, "out vec4 g3_frag_color;\n");
    }
    strcat(src, user);
    return src;
}

static const char RAW_FS_PREFIX[] =
    "precision highp float;\n"
    "precision highp int;\n"
    "uniform vec3 cameraPosition;\n"
    "uniform float u_g3_tone_mode;\n"
    "uniform float u_g3_exposure;\n"
    "uniform float u_g3_output_srgb;\n"
    "vec3 g3_tone_map(vec3 x){x=max(x,vec3(0.0));int m=int(u_g3_tone_mode+0.5);if(m==0)return x;"
    "x*=u_g3_exposure;if(m==1)return x/(vec3(1.0)+x);"
    "if(m==2)return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0);return x;}\n"
    "vec3 g3_encode_srgb(vec3 c){vec3 lo=c*12.92;vec3 hi=1.055*pow(max(c,vec3(0.0)),vec3(1.0/2.4))-0.055;"
    "return mix(lo,hi,step(vec3(0.0031308),c));}\n";

static int raw_uniform_components(int type) {
    switch (type) {
    case RAW_T_FLOAT: case RAW_T_INT: return 1;
    case RAW_T_VEC2: return 2;
    case RAW_T_VEC3: return 3;
    case RAW_T_VEC4: return 4;
    case RAW_T_MAT4: return 16;
    default: return 0;
    }
}

static int link_raw_program(raw_program *rp, GLuint vs, GLuint fs) {
    GLuint p = glCreateProgram();
    static const struct { const char *name; int loc; } attrs[] = {
        { "position", 0 }, { "normal", 1 }, { "uv", 2 }, { "_g3_uv01", 2 },
        { "_g3_uv45", 8 }, { "_g3_uv67", 9 }, { "_g3_uv23", 14 },
        { "color", 7 }, { "tangent", 15 } };
    for (int i = 0; i < 9; i++) glBindAttribLocation(p, attrs[i].loc, attrs[i].name);
    glAttachShader(p, vs);
    glAttachShader(p, fs);
    glLinkProgram(p);
    GLint ok = 0;
    glGetProgramiv(p, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[2048];
        glGetProgramInfoLog(p, (GLsizei)sizeof(log) - 1, NULL, log);
        fprintf(stderr, "g3_web: raw program did not link:\n%s\n", log);
        report(log);
        glDeleteProgram(p);
        return 0;
    }
    rp->program = p;
    return 1;
}

static int build_raw_program(raw_program *rp) {
    char *vs = NULL, *fs = NULL;
    if (rp->glsl3) {
        int vfrag = 0, ffrag = 0;
        char *v = raw_glsl3_translate(rp->vertex, 1, &vfrag);
        char *f = raw_glsl3_translate(rp->fragment, 0, &ffrag);
        if (!v || !f) { free(v); free(f); return 0; }
        vs = raw_glsl3_source(v, 1, vfrag);
        fs = raw_glsl3_source(f, 0, ffrag);
        free(v); free(f);
    } else {
        size_t vs_len = sizeof(RAW_VS_PREFIX) - 1 + strlen(rp->vertex) + 1;
        size_t fs_len = sizeof(RAW_FS_PREFIX) - 1 + strlen(rp->fragment) + 1;
        vs = malloc(vs_len); fs = malloc(fs_len);
        if (vs && fs) {
            char *p = vs;
            memcpy(p, RAW_VS_PREFIX, sizeof(RAW_VS_PREFIX) - 1); p += sizeof(RAW_VS_PREFIX) - 1;
            strcpy(p, rp->vertex);
            p = fs;
            memcpy(p, RAW_FS_PREFIX, sizeof(RAW_FS_PREFIX) - 1); p += sizeof(RAW_FS_PREFIX) - 1;
            strcpy(p, rp->fragment);
        }
    }
    if (!vs || !fs) { free(vs); free(fs); return 0; }
    GLuint v = compile_shader(GL_VERTEX_SHADER, vs, "raw vertex");
    GLuint f = compile_shader(GL_FRAGMENT_SHADER, fs, "raw fragment");
    free(vs); free(fs);
    if (!v || !f) { if (v) glDeleteShader(v); if (f) glDeleteShader(f); return 0; }
    int linked = link_raw_program(rp, v, f);
    glDeleteShader(v); glDeleteShader(f);
    if (!linked) return 0;
    rp->u_model = glGetUniformLocation(rp->program, "modelMatrix");
    rp->u_model_view = glGetUniformLocation(rp->program, "modelViewMatrix");
    rp->u_projection = glGetUniformLocation(rp->program, "projectionMatrix");
    rp->u_view = glGetUniformLocation(rp->program, "viewMatrix");
    rp->u_camera = glGetUniformLocation(rp->program, "cameraPosition");
    rp->u_normal_matrix = glGetUniformLocation(rp->program, "normalMatrix");
    rp->u_tone_mode = glGetUniformLocation(rp->program, "u_g3_tone_mode");
    rp->u_exposure = glGetUniformLocation(rp->program, "u_g3_exposure");
    rp->u_output_srgb = glGetUniformLocation(rp->program, "u_g3_output_srgb");
    int unit = 7; /* 0..6 stay reserved like the lit programs */
    for (int i = 0; i < rp->uniform_count; i++) {
        raw_uniform *u = &rp->uniforms[i];
        if (u->type == RAW_T_SAMPLER) {
            u->unit = unit++;
            if (u->unit >= fragment_texture_units) {
                report("Raw shader material exceeds the device's fragment texture budget.");
                return 0;
            }
            u->location = glGetUniformLocation(rp->program, u->name);
            if (u->location < 0 && u->count > 1) {
                char indexed[RAW_MAX_NAME + 4];
                snprintf(indexed, sizeof(indexed), "%s[0]", u->name);
                u->location = glGetUniformLocation(rp->program, indexed);
            }
        } else {
            u->unit = -1;
            /* Array uniforms must be queried by their first element's name. */
            if (u->count > 1) {
                char indexed[RAW_MAX_NAME + 4];
                snprintf(indexed, sizeof(indexed), "%s[0]", u->name);
                u->location = glGetUniformLocation(rp->program, indexed);
            }
            if (u->location < 0 || u->count <= 1)
                u->location = glGetUniformLocation(rp->program, u->name);
        }
    }
    /* Samplers the app never set still need a defined binding: without an
       entry their GL uniform defaults to unit 0 and samples whatever another
       program left bound there — including the render target being drawn,
       which is a feedback loop. Give each declared sampler an entry that
       binds no texture until the app provides one. */
    {
        GLint active = 0;
        glGetProgramiv(rp->program, GL_ACTIVE_UNIFORMS, &active);
        for (int i = 0; i < active; i++) {
            char name[RAW_MAX_NAME + 8];
            GLenum type = 0;
            GLint size = 0;
            glGetActiveUniform(rp->program, i, sizeof(name), NULL, &size, &type, name);
            if (type != GL_SAMPLER_2D && type != GL_SAMPLER_3D && type != GL_SAMPLER_CUBE &&
                type != GL_SAMPLER_2D_SHADOW && type != GL_SAMPLER_2D_ARRAY &&
                type != GL_SAMPLER_2D_ARRAY_SHADOW && type != GL_SAMPLER_CUBE_SHADOW) continue;
            /* Array samplers report as name[0]; the app sets the base name. */
            char base[RAW_MAX_NAME + 8];
            snprintf(base, sizeof(base), "%s", name);
            char *br = strstr(base, "[");
            if (br) *br = 0;
            int known = 0;
            for (int j = 0; j < rp->uniform_count; j++)
                if (rp->uniforms[j].type == RAW_T_SAMPLER && !strcmp(rp->uniforms[j].name, base)) { known = 1; break; }
            if (known || rp->uniform_count >= RAW_MAX_UNIFORMS) continue;
            raw_uniform *u = &rp->uniforms[rp->uniform_count++];
            memset(u, 0, sizeof(*u));
            snprintf(u->name, sizeof(u->name), "%s", base);
            u->type = RAW_T_SAMPLER;
            u->count = 1;
            u->location = glGetUniformLocation(rp->program, name);
            if (u->location < 0) u->location = glGetUniformLocation(rp->program, base);
            u->unit = unit++;
            if (u->unit >= fragment_texture_units) {
                report("Raw shader material exceeds the device's fragment texture budget.");
                return 0;
            }
            u->texture = -1;
        }
    }
    rp->uploaded_generation = 0; /* forces the first uniform upload */
    return 1;
}

static void raw_mat4_mul(const g3_mat4 *a, const g3_mat4 *b, float out[16]) {
    for (int c = 0; c < 4; c++) for (int r = 0; r < 4; r++) {
        float sum = 0.0f;
        for (int k = 0; k < 4; k++) sum += a->m[k * 4 + r] * b->m[c * 4 + k];
        out[c * 4 + r] = sum;
    }
}

static void raw_upload_uniforms(raw_program *rp) {
    int ibuf[RAW_MAX_COUNT];
    for (int i = 0; i < rp->uniform_count; i++) {
        raw_uniform *u = &rp->uniforms[i];
        if (u->location < 0) continue;
        switch (u->type) {
        case RAW_T_FLOAT: glUniform1fv(u->location, u->count, u->values); break;
        case RAW_T_INT:
            for (int k = 0; k < u->count; k++) ibuf[k] = (int)lrintf(u->values[k]);
            glUniform1iv(u->location, u->count, ibuf);
            break;
        case RAW_T_VEC2: glUniform2fv(u->location, u->count, u->values); break;
        case RAW_T_VEC3: glUniform3fv(u->location, u->count, u->values); break;
        case RAW_T_VEC4: glUniform4fv(u->location, u->count, u->values); break;
        case RAW_T_MAT4: glUniformMatrix4fv(u->location, u->count, GL_FALSE, u->values); break;
        }
    }
}

static void raw_upload_samplers(raw_program *rp) {
    for (int i = 0; i < rp->uniform_count; i++) {
        raw_uniform *u = &rp->uniforms[i];
        if (u->type != RAW_T_SAMPLER || u->location < 0) continue;
        int32_t t = u->texture;
        int ok = t >= 0 && t < texture_count && textures[t];
        glActiveTexture(GL_TEXTURE0 + u->unit);
        glBindTexture(ok && texture_is_3d[t] ? GL_TEXTURE_3D : GL_TEXTURE_2D, ok ? textures[t] : 0);
        glUniform1i(u->location, u->unit);
    }
}

static void raw_upload_frame(raw_program *rp, const g3_draw_item *it) {
    float model_view[16];
    raw_mat4_mul(&raw_frame_view->view, &it->model, model_view);
    upload_matrix4(rp->u_model_view, 1, GL_FALSE, model_view);
    upload_matrix4(rp->u_model, 1, GL_FALSE, it->model.m);
    upload_matrix4(rp->u_projection, 1, GL_FALSE, raw_frame_view->projection.m);
    upload_matrix4(rp->u_view, 1, GL_FALSE, raw_frame_view->view.m);
    if (rp->u_normal_matrix >= 0) {
        float nm[9];
        g3_normal_matrix(&it->model, nm);
        glUniformMatrix3fv(rp->u_normal_matrix, 1, GL_FALSE, nm);
    }
    if (rp->u_camera >= 0)
        glUniform3f(rp->u_camera, raw_frame_view->eye.x, raw_frame_view->eye.y, raw_frame_view->eye.z);
    if (rp->u_tone_mode >= 0) glUniform1f(rp->u_tone_mode, (float)tone_map_inline_frame);
    if (rp->u_exposure >= 0) glUniform1f(rp->u_exposure, raw_frame_view->params.w);
    if (rp->u_output_srgb >= 0) glUniform1f(rp->u_output_srgb, (float)output_srgb_inline_frame);
    if (rp->uploaded_generation != rp->generation) {
        raw_upload_uniforms(rp);
        rp->uploaded_generation = rp->generation;
    }
    raw_upload_samplers(rp);
}

static void draw_raw_item(const g3_draw_item *it, web_mesh *m) {
    raw_program *rp = active_raw;
    if (it->double_sided) glDisable(GL_CULL_FACE); else glEnable(GL_CULL_FACE);
    if (it->params.w > 0.5f) {
        glEnable(GL_BLEND);
        glDepthMask(GL_FALSE);
        if (it->alpha_mode == 3) glBlendFunc(GL_ONE, GL_ONE);
        else if (it->alpha_mode == 4) glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
        else glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    } else {
        glDisable(GL_BLEND);
        glDepthMask(GL_TRUE);
    }
    raw_upload_frame(rp, it);
    glBindVertexArray(m->vao);
    clear_instance_attributes(m);
    glDrawElements(GL_TRIANGLES, m->count, GL_UNSIGNED_INT, (const void *)0);
    scene_draw_calls++;
}

uint8_t g3p_raw_shader_create(int32_t id, g3_u8_slice vertex, g3_u8_slice fragment, int32_t glsl3) {
    if (id < 0 || id >= RAW_SHADER_MAX || raw_programs[id].active ||
        !vertex.data || !fragment.data || vertex.len <= 0 || fragment.len <= 0 ||
        vertex.len + fragment.len > 262144) return 0;
    for (int64_t i = 0; i < vertex.len; i++) if (vertex.data[i] == 0) return 0;
    for (int64_t i = 0; i < fragment.len; i++) if (fragment.data[i] == 0) return 0;
    char *v = dup_glsl(vertex), *f = dup_glsl(fragment);
    if (!v || !f) { free(v); free(f); return 0; }
    raw_program *rp = &raw_programs[id];
    memset(rp, 0, sizeof(*rp));
    rp->active = 1;
    rp->glsl3 = glsl3 != 0;
    rp->vertex = v;
    rp->fragment = f;
    rp->generation = 1;
    return 1;
}

void g3p_raw_shader_release(int32_t id) {
    if (id < 0 || id >= RAW_SHADER_MAX) return;
    raw_program *rp = &raw_programs[id];
    if (rp->program) glDeleteProgram(rp->program);
    for (int i = 0; i < rp->uniform_count; i++) free(rp->uniforms[i].values);
    free(rp->vertex);
    free(rp->fragment);
    memset(rp, 0, sizeof(*rp));
}

static raw_program *raw_program_at(int32_t id) {
    return id >= 0 && id < RAW_SHADER_MAX && raw_programs[id].active ? &raw_programs[id] : NULL;
}

uint8_t g3p_raw_shader_uniform(int32_t id, g3_u8_slice name, int32_t type, int32_t count, g3_f32_slice values) {
    raw_program *rp = raw_program_at(id);
    int components = raw_uniform_components(type);
    if (!rp || !name.data || name.len <= 0 || name.len >= RAW_MAX_NAME || components <= 0 ||
        type == RAW_T_SAMPLER || count < 1 || count > RAW_MAX_COUNT ||
        values.len != (int64_t)count * components) return 0;
    for (int64_t i = 0; i < name.len; i++) if (name.data[i] == 0 || name.data[i] < 32 || name.data[i] > 126) return 0;
    /* Re-setting an existing uniform replaces its values in place. */
    raw_uniform *existing = NULL;
    for (int i = 0; i < rp->uniform_count; i++)
        if (rp->uniforms[i].type == type && strlen(rp->uniforms[i].name) == (size_t)name.len &&
            !memcmp(rp->uniforms[i].name, name.data, (size_t)name.len)) { existing = &rp->uniforms[i]; break; }
    if (existing) {
        if (existing->count != count) {
            float *grown = realloc(existing->values, (size_t)count * components * sizeof(float));
            if (!grown) return 0;
            existing->values = grown;
            existing->count = count;
        }
        memcpy(existing->values, values.data, (size_t)values.len * sizeof(float));
        rp->generation++;
        return 1;
    }
    if (rp->uniform_count >= RAW_MAX_UNIFORMS) return 0;
    raw_uniform *u = &rp->uniforms[rp->uniform_count];
    memset(u, 0, sizeof(*u));
    memcpy(u->name, name.data, (size_t)name.len);
    u->name[name.len] = 0;
    u->type = type;
    u->count = count;
    u->location = -1;
    u->unit = -1;
    u->texture = -1;
    u->values = malloc((size_t)count * components * sizeof(float));
    if (!u->values) return 0;
    memcpy(u->values, values.data, (size_t)values.len * sizeof(float));
    if (rp->program) {
        /* Program already built: resolve now and force a re-upload. */
        if (type != RAW_T_SAMPLER && count > 1) {
            char indexed[RAW_MAX_NAME + 4];
            snprintf(indexed, sizeof(indexed), "%s[0]", u->name);
            u->location = glGetUniformLocation(rp->program, indexed);
        }
        if (u->location < 0) u->location = glGetUniformLocation(rp->program, u->name);
    }
    rp->uniform_count++;
    rp->generation++;
    return 1;
}

uint8_t g3p_raw_shader_uniform_texture(int32_t id, g3_u8_slice name, int32_t texture) {
    raw_program *rp = raw_program_at(id);
    if (!rp || !name.data || name.len <= 0 || name.len >= RAW_MAX_NAME) return 0;
    for (int64_t i = 0; i < name.len; i++) if (name.data[i] == 0 || name.data[i] < 32 || name.data[i] > 126) return 0;
    /* Re-setting an existing sampler updates it in place. */
    raw_uniform *u = NULL;
    for (int i = 0; i < rp->uniform_count; i++)
        if (rp->uniforms[i].type == RAW_T_SAMPLER && strlen(rp->uniforms[i].name) == (size_t)name.len &&
            !memcmp(rp->uniforms[i].name, name.data, (size_t)name.len)) { u = &rp->uniforms[i]; break; }
    if (!u) {
        if (rp->uniform_count >= RAW_MAX_UNIFORMS) return 0;
        u = &rp->uniforms[rp->uniform_count++];
        memset(u, 0, sizeof(*u));
        memcpy(u->name, name.data, (size_t)name.len);
        u->name[name.len] = 0;
        u->type = RAW_T_SAMPLER;
        u->count = 1;
        u->location = -1;
        u->texture = -1;
        u->unit = -1;
    }
    u->texture = texture;
    if (rp->program) {
        if (u->unit < 0) {
            /* Late registration after the build: take the next free unit. */
            int unit = 7;
            for (int i = 0; i < rp->uniform_count; i++)
                if (rp->uniforms[i].type == RAW_T_SAMPLER && rp->uniforms[i].unit >= unit)
                    unit = rp->uniforms[i].unit + 1;
            if (unit >= fragment_texture_units) {
                report("Raw shader material exceeds the device's fragment texture budget.");
                return 0;
            }
            u->unit = unit;
        }
        u->location = glGetUniformLocation(rp->program, u->name);
    }
    rp->generation++;
    return 1;
}

uint8_t g3p_post_process_shader_run(int32_t shader_id, int32_t source, int32_t destination) {
    web_render_target *target = NULL;
    for (int32_t i = 0; i < render_target_count; i++) if (render_targets[i].id == destination) { target = &render_targets[i]; break; }
    if (!ctx || shader_id < 0 || shader_id >= 64 || !custom_post_shaders[shader_id].program ||
        source < 0 || source >= texture_count || !textures[source] || source == destination || !target || !custom_post_vao) return 0;
    glBindFramebuffer(GL_FRAMEBUFFER,target->fbo);
    glViewport(0,0,texture_widths[destination],texture_heights[destination]);
    glDisable(GL_DEPTH_TEST); glDisable(GL_CULL_FACE); glDisable(GL_BLEND);
    glUseProgram(custom_post_shaders[shader_id].program);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D,textures[source]);
    glUniform1i(custom_post_shaders[shader_id].source,0);
    glBindVertexArray(custom_post_vao); glDrawArrays(GL_TRIANGLES,0,3); glBindVertexArray(0);
    glBindFramebuffer(GL_FRAMEBUFFER,0);
    if (target->mipmapped) { glBindTexture(GL_TEXTURE_2D,textures[destination]); glGenerateMipmap(GL_TEXTURE_2D); }
    glViewport(0,0,surf_w,surf_h);
    glEnable(GL_DEPTH_TEST); glEnable(GL_CULL_FACE);
    return glGetError() == GL_NO_ERROR;
}

void g3p_draw_frame(g3_draw_item_slice items, const g3_view_state *view) {
    if (!ctx || !shader.program) return;
#ifdef G3_BENCHMARK_TIMING
    double scene_draw_start_ms = emscripten_get_now();
#endif
    scene_draw_calls = 0;
    frame_fog_enabled = view->fog.w > 0.0f;
    int requested = view->shadow_resolution == 256 || view->shadow_resolution == 512 || view->shadow_resolution == 1024 ? view->shadow_resolution : 512;
    if (allocated_shadow_size && allocated_shadow_size != requested) {
        if (shadow_program) glDeleteProgram(shadow_program);
        if (shadow_fbo) glDeleteFramebuffers(1,&shadow_fbo);
        if (shadow_texture) glDeleteTextures(1,&shadow_texture);
        for (int s = 0; s < 2; s++) {
            if (point_shadow_textures[s]) glDeleteTextures(1,&point_shadow_textures[s]);
            if (spot_shadow_textures[s]) glDeleteTextures(1,&spot_shadow_textures[s]);
        }
        shadow_program=shadow_fbo=shadow_texture=0;
        point_shadow_textures[0]=point_shadow_textures[1]=spot_shadow_textures[0]=spot_shadow_textures[1]=0;
        allocated_shadow_size=0;
    }
    shadow_map_size=requested;
    web_render_target *target = NULL;
    if (view->render_target >= 0) for (int32_t i = 0; i < render_target_count; i++)
        if (render_targets[i].id == view->render_target) { target = &render_targets[i]; break; }
    g3_view_state safe_view;
    if (target) {
        safe_view = *view;
        if (safe_view.environment_texture == view->render_target) safe_view.environment_texture = -1;
        view = &safe_view;
    }
    if (view->shadow_params.x > 0.5f && ensure_shadow_map()) render_shadow_map(items, view, &view->shadow_view_proj, shadow_texture);
    for (int s = 0; s < 2; s++) {
        if (view->point_shadow_params[s].x > 0.5f && view->point_shadow_light_index[s] >= 0 && view->point_shadow_light_index[s] < view->light_count)
            render_point_shadow_slot(items, view, s);
        if (view->spot_shadow_params[s].x > 0.5f && view->spot_shadow_light_index[s] >= 0 && view->spot_shadow_light_index[s] < view->light_count && view->lights[view->spot_shadow_light_index[s]].position.w > 1.5f && ensure_spot_shadow_map(s))
            render_shadow_map(items, view, &view->spot_shadow_view_proj[s], spot_shadow_textures[s]);
    }
    /* Shadow passes bind their own maps on texture units also used by materials. */
    if (view->shadow_params.x > 0.5f || view->point_shadow_params[0].x > 0.5f || view->point_shadow_params[1].x > 0.5f ||
        view->spot_shadow_params[0].x > 0.5f || view->spot_shadow_params[1].x > 0.5f)
        cached_material_valid = 0;
    raw_frame_view = view;
    int tone_mode=target ? 0 : (int)(view->params.z+0.5f);
    int tone=tone_mode!=0;
    int encode=0;
    int has_blended = 0;
    if (!target && view->params.y > 0.5f) {
        for (int64_t i = 0; i < items.len; i++) {
            if (items.data[i].params.w > 0.5f) { has_blended = 1; break; }
        }
    }
    tone_map_inline_frame=!target && tone && !hdr_color_buffer_supported ? tone_mode : 0;
    if (tone && hdr_color_buffer_supported) {
        encode=ensure_output_target(1);
        if(!encode) tone_map_inline_frame=tone_mode;
    }
    if (!target && !encode && ((view->post_process&1) || (view->params.y>0.5f && has_blended)))
        encode=ensure_output_target(0);
    output_srgb_inline_frame = !target && !encode && view->params.y > 0.5f;
    glBindFramebuffer(GL_FRAMEBUFFER, target ? target->fbo : (encode ? output_fbo : 0));
    glViewport(0, 0, target ? view->target_width : surf_w, target ? view->target_height : surf_h);
    if (target) {
        /* Texture-unit bindings persist across programs; a stale binding of
           the target's own texture on any unit reads as a feedback loop even
           when the drawn program does not sample it. Every draw path binds
           its textures explicitly, so clearing is safe. */
        for (int u = 0; u < fragment_texture_units && u < 32; u++) {
            glActiveTexture(GL_TEXTURE0 + u);
            glBindTexture(GL_TEXTURE_2D, 0);
            glBindTexture(GL_TEXTURE_3D, 0);
        }
    }
    float cr=view->clear.x,cg=view->clear.y,cb=view->clear.z;
    if(tone_map_inline_frame){
        cr*=view->params.w;cg*=view->params.w;cb*=view->params.w;
        if(tone_map_inline_frame==1){cr=cr/(1.0f+cr);cg=cg/(1.0f+cg);cb=cb/(1.0f+cb);}
        else {cr=fminf(1.0f,fmaxf(0.0f,(cr*(2.51f*cr+0.03f))/(cr*(2.43f*cr+0.59f)+0.14f)));cg=fminf(1.0f,fmaxf(0.0f,(cg*(2.51f*cg+0.03f))/(cg*(2.43f*cg+0.59f)+0.14f)));cb=fminf(1.0f,fmaxf(0.0f,(cb*(2.51f*cb+0.03f))/(cb*(2.43f*cb+0.59f)+0.14f)));}
    }
    if (output_srgb_inline_frame) {
        cr=encode_srgb_channel(cr);cg=encode_srgb_channel(cg);cb=encode_srgb_channel(cb);
    }
    glClearColor(cr,cg,cb,1.0f);
    glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);

    GLuint bound_program = 0;
    if (target) glBlendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ZERO, GL_ONE);
    for (int64_t i = 0; i < items.len;) {
        if (target && item_samples_texture(&items.data[i], view->render_target)) { i++; continue; }
        int32_t count = 1;
        int raw_item = items.data[i].shader >= RAW_SHADER_BASE && items.data[i].shader < RAW_SHADER_BASE + RAW_SHADER_MAX;
        /* Raw programs take modelMatrix as a uniform, so they cannot use the
           instanced path; each item draws on its own. */
        if (!raw_item && items.data[i].params.w <= 0.5f && items.data[i].mesh >= 0 && items.data[i].mesh < mesh_count) {
            while (i + count < items.len && scene_compatible(&items.data[i], &items.data[i + count])) count++;
        }
        if (select_material_shader(&items.data[i])) {
            GLuint program = active_raw ? active_raw->program : shader.program;
            if (bound_program != program) {
                glUseProgram(program);
                if (!active_raw) bind_view(view);
                bound_program = program;
            }
            draw_item(items, i, count);
        }
        i += count;
    }
    glBindVertexArray(0);
    glBindSampler(0, 0); /* Do not leak the environment sampler into later passes. */
    glDisable(GL_BLEND);
    glDepthMask(GL_TRUE);
    if (target) glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);

    if (encode && !target) present_output(view);
    if (target && target->mipmapped) {
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, textures[target->id]);
        glGenerateMipmap(GL_TEXTURE_2D);
    }

    report_first_gl_error();
#ifdef G3_BENCHMARK_TIMING
    last_scene_draw_ms = emscripten_get_now() - scene_draw_start_ms;
#endif
}

/* --- the surface, queried and resized by the host --- */

int g3_backend_resize(int width, int height) {
    if (width == surf_w && height == surf_h) return 1;
    set_surface_size(width, height);
    return 1;
}

uint32_t g3p_read_pixel(int32_t x, int32_t y) {
    if (!ctx || x < 0 || y < 0 || x >= surf_w || y >= surf_h) return 0;
    uint8_t rgba[4] = {0, 0, 0, 0};
    glReadPixels(x, surf_h - 1 - y, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
    return ((uint32_t)rgba[0] << 16) | ((uint32_t)rgba[1] << 8) | (uint32_t)rgba[2];
}

/* There is no file to write in the browser; the page can grab the canvas. */
uint8_t g3p_save_frame(g3_u8_slice path) {
    (void)path;
    return 0;
}

/* --- the C host: build the surface, then hand the loop to the page ---

   `g3_host_start` is the page's entry point: it sets the Goose runtime up and
   builds the GL surface, and the page calls it once the canvas has its real
   size. There is no main loop here on purpose: the page owns the clock (it has
   the refresh rate and the tab's visibility) and calls `g3_app_frame` from
   requestAnimationFrame, so a backgrounded tab costs nothing and the engine is
   handed the real dt. */

EMSCRIPTEN_KEEPALIVE int g3_host_start(int width, int height) {
    if (width <= 0 || height <= 0) {
        double css_w = 0, css_h = 0;
        emscripten_get_element_css_size(canvas_selector, &css_w, &css_h);
        width = (int)(css_w > 0 ? css_w : 1280);
        height = (int)(css_h > 0 ? css_h : 720);
    }
    goose_init(0, NULL);
    if (!g3_app_init(width, height)) {
        EM_ASM({ if (window.gooseSurfaceFailed) window.gooseSurfaceFailed(); });
        return 0;
    }
    return 1;
}

/* Nothing runs here: everything starts from g3_host_start. */
int main(void) { return 0; }
