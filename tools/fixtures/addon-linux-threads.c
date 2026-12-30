#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t condition = PTHREAD_COND_INITIALIZER;
static void *idle(void *unused) {
  (void) unused;
  pthread_mutex_lock(&mutex);
  for (;;) pthread_cond_wait(&condition, &mutex);
  return NULL;
}
int main(int argc, char **argv) {
  const int desired = argc > 1 ? atoi(argv[1]) : 0;
  const int hold = argc > 2 && strcmp(argv[2], "hold") == 0;
  if (desired < 1 || desired > 128) return 64;
  alarm(10); /* A dead test driver can never leave a pressure process behind. */
  struct rlimit before, after;
  if (getrlimit(RLIMIT_NPROC, &before)) return 65;
  int raise_result = 0, raise_errno = 0;
  if (!hold) {
    const struct rlimit attempted = { before.rlim_cur + 1, before.rlim_max + 1 };
    errno = 0; raise_result = setrlimit(RLIMIT_NPROC, &attempted); raise_errno = errno;
  }
  if (getrlimit(RLIMIT_NPROC, &after)) return 66;
  pthread_t threads[128]; pthread_attr_t attr;
  if (pthread_attr_init(&attr) || pthread_attr_setstacksize(&attr, 65536)) return 67;
  int created = 0, error = 0;
  for (; created < desired; created++) {
    error = pthread_create(&threads[created], &attr, idle, NULL);
    if (error) break;
  }
  printf("{\"created\":%d,\"error\":%d,\"soft\":%llu,\"hard\":%llu,\"afterHard\":%llu,\"raiseResult\":%d,\"raiseErrno\":%d}\n",
    created, error, (unsigned long long) before.rlim_cur, (unsigned long long) before.rlim_max,
    (unsigned long long) after.rlim_max, raise_result, raise_errno);
  fflush(stdout);
  if (hold) getchar();
  return 0;
}
