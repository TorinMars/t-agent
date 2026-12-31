// The JNI layer over librime's C API. Text crosses as UTF-8 byte arrays, because JNI's modified UTF-8 breaks characters outside the basic plane.
// Nothing here logs.
#include <jni.h>

#include <cstring>
#include <string>
#include <vector>

#include "rime_api.h"
#include "rime_levers_api.h"

namespace {

RimeApi* api() {
  static RimeApi* instance = rime_get_api();
  return instance;
}

std::string text(JNIEnv* env, jbyteArray bytes) {
  const jsize size = env->GetArrayLength(bytes);
  std::string out(static_cast<size_t>(size), '\0');
  if (size > 0) env->GetByteArrayRegion(bytes, 0, size, reinterpret_cast<jbyte*>(out.data()));
  return out;
}

jbyteArray bytes(JNIEnv* env, const char* value) {
  if (!value) return nullptr;
  const jsize size = static_cast<jsize>(std::strlen(value));
  jbyteArray out = env->NewByteArray(size);
  if (out && size > 0) env->SetByteArrayRegion(out, 0, size, reinterpret_cast<const jbyte*>(value));
  return out;
}

// librime's user dictionary tools (the learned words). Null when the module is missing.
RimeLeversApi* levers() {
  RimeModule* module = api()->find_module("levers");
  return module ? reinterpret_cast<RimeLeversApi*>(module->get_api()) : nullptr;
}

}  // namespace

#define JNI(type, name) extern "C" JNIEXPORT type JNICALL Java_local_tagent_android_rime_RimeNative_##name

JNI(void, setup)(JNIEnv* env, jobject, jbyteArray shared, jbyteArray user) {
  // librime keeps the pointers it is given.
  static std::string shared_dir, user_dir;
  shared_dir = text(env, shared);
  user_dir = text(env, user);
  RIME_STRUCT(RimeTraits, traits);
  traits.shared_data_dir = shared_dir.c_str();
  traits.user_data_dir = user_dir.c_str();
  traits.distribution_name = "T-Input";
  traits.distribution_code_name = "t-input";
  traits.distribution_version = "1";
  traits.app_name = "rime.t-input";
  traits.min_log_level = 3;
  traits.log_dir = "";
  api()->setup(&traits);
  api()->initialize(&traits);
}

// Compiles what changed and returns when it is done. Returns false when there was nothing to do.
JNI(jboolean, deploy)(JNIEnv*, jobject, jboolean full) {
  if (!api()->start_maintenance(full)) return JNI_FALSE;
  api()->join_maintenance_thread();
  return JNI_TRUE;
}

JNI(jlong, createSession)(JNIEnv* env, jobject, jbyteArray schema) {
  const RimeSessionId session = api()->create_session();
  if (session && !api()->select_schema(session, text(env, schema).c_str())) {
    api()->destroy_session(session);
    return 0;
  }
  return static_cast<jlong>(session);
}

JNI(void, destroySession)(JNIEnv*, jobject, jlong session) { api()->destroy_session(static_cast<RimeSessionId>(session)); }

JNI(jboolean, processKey)(JNIEnv*, jobject, jlong session, jint key, jint mask) {
  return api()->process_key(static_cast<RimeSessionId>(session), key, mask) ? JNI_TRUE : JNI_FALSE;
}

JNI(jbyteArray, takeCommit)(JNIEnv* env, jobject, jlong session) {
  RIME_STRUCT(RimeCommit, commit);
  if (!api()->get_commit(static_cast<RimeSessionId>(session), &commit)) return nullptr;
  jbyteArray out = bytes(env, commit.text);
  api()->free_commit(&commit);
  return out;
}

JNI(jbyteArray, preedit)(JNIEnv* env, jobject, jlong session) {
  RIME_STRUCT(RimeContext, context);
  if (!api()->get_context(static_cast<RimeSessionId>(session), &context)) return nullptr;
  jbyteArray out = bytes(env, context.composition.preedit);
  api()->free_context(&context);
  return out;
}

// The raw keys typed so far (what Enter commits).
JNI(jbyteArray, input)(JNIEnv* env, jobject, jlong session) { return bytes(env, api()->get_input(static_cast<RimeSessionId>(session))); }

// Puts [input] in place of the raw keys and leaves the caret at its end; parts chosen before the first changed key stay chosen.
JNI(jboolean, setInput)(JNIEnv* env, jobject, jlong session, jbyteArray input) {
  return api()->set_input(static_cast<RimeSessionId>(session), text(env, input).c_str()) ? JNI_TRUE : JNI_FALSE;
}

JNI(jobjectArray, candidates)(JNIEnv* env, jobject, jlong session, jint limit) {
  std::vector<std::string> found;
  RimeCandidateListIterator iterator = {};
  if (api()->candidate_list_begin(static_cast<RimeSessionId>(session), &iterator)) {
    while (static_cast<jint>(found.size()) < limit && api()->candidate_list_next(&iterator)) {
      found.emplace_back(iterator.candidate.text ? iterator.candidate.text : "");
    }
    api()->candidate_list_end(&iterator);
  }
  jclass element = env->FindClass("[B");
  jobjectArray out = env->NewObjectArray(static_cast<jsize>(found.size()), element, nullptr);
  for (size_t i = 0; i < found.size(); ++i) {
    jbyteArray one = bytes(env, found[i].c_str());
    env->SetObjectArrayElement(out, static_cast<jsize>(i), one);
    env->DeleteLocalRef(one);
  }
  return out;
}

JNI(jboolean, select)(JNIEnv*, jobject, jlong session, jint index) {
  return api()->select_candidate(static_cast<RimeSessionId>(session), static_cast<size_t>(index)) ? JNI_TRUE : JNI_FALSE;
}

JNI(void, clear)(JNIEnv*, jobject, jlong session) { api()->clear_composition(static_cast<RimeSessionId>(session)); }

JNI(void, setOption)(JNIEnv* env, jobject, jlong session, jbyteArray name, jboolean value) {
  api()->set_option(static_cast<RimeSessionId>(session), text(env, name).c_str(), value ? True : False);
}

// The learned words. librime opens the dictionary itself, so every session must be closed first (closeSessions).
JNI(void, closeSessions)(JNIEnv*, jobject) { api()->cleanup_all_sessions(); }

JNI(jboolean, findSession)(JNIEnv*, jobject, jlong session) { return api()->find_session(static_cast<RimeSessionId>(session)) ? JNI_TRUE : JNI_FALSE; }

// Writes the snapshot of a dictionary into the sync folder of this installation.
JNI(jboolean, backupUserDict)(JNIEnv* env, jobject, jbyteArray name) {
  RimeLeversApi* tools = levers();
  return tools && tools->backup_user_dict(text(env, name).c_str()) ? JNI_TRUE : JNI_FALSE;
}

JNI(jbyteArray, userDataSyncDir)(JNIEnv* env, jobject) {
  char dir[4096] = {0};
  api()->get_user_data_sync_dir(dir, sizeof(dir) - 1);
  return bytes(env, dir);
}

// Merges a "text <Tab> code <Tab> count" file into a dictionary; a negative count marks the word deleted. The number of lines read, -1 on failure.
JNI(jint, importUserDict)(JNIEnv* env, jobject, jbyteArray name, jbyteArray file) {
  RimeLeversApi* tools = levers();
  return tools ? tools->import_user_dict(text(env, name).c_str(), text(env, file).c_str()) : -1;
}
