# Supabase 가족 일정 공유

`migrations/20261210130000_family_calendar.sql`은 PostgreSQL 기반의 가족 일정 저장소를 만든다. Cloudflare Pages는 `site/` 폴더에서 앱을 계속 제공한다.

## 시험 프로젝트 연결

1. Supabase SQL Editor에서 마이그레이션을 실행한다. 앱의 `site/index.html` 하단 `family-sync.js` 태그에 프로젝트 URL과 `data-publishable-key`를 지정한다. 앱에는 Supabase의 `sb_publishable_` 키를 사용한다. 키를 지정하면 홈 화면 오른쪽 위에 **계정** 버튼이 표시된다.
2. Supabase **Authentication → Users**에서 이메일과 비밀번호를 가진 시험 계정을 추가하고 이메일이 확인된 상태로 설정한다. 프로젝트 관리자 권한으로 `family_calendars`에 빈 달력을 만들고 시험 계정 두 명의 `auth.users.id`를 `family_calendar_members`에 등록한다. 미등록 시험 계정도 따로 준비한다.
3. 로그인한 시험 계정으로 읽기, 등록·수정·삭제, 권한 회수를 확인한다. 두 기기에서 각각 다른 일정을 저장하고 같은 일정을 저장하는 경우도 확인한다. 다른 기기의 변경은 **공유 일정 새로고침**을 눌러 가져온다. 시험 화면에서 공유 일정과 기기 일정을 명시적으로 전환한다.
4. iPhone에서 로그인과 기기 간 일정 갱신을 확인한 후 기존 기기 일정을 공유 캘린더로 가져오는 절차를 검증한다. 가져오기 전에 기존 백업을 보관한다.

## Google 로그인과 가족 초대 켜기

1. 기존 일정 마이그레이션을 적용한 프로젝트에서 `migrations/20261210143000_family_calendar_invites.sql`만 추가 적용한다.
2. Google Auth Platform에서 **Web application** OAuth 클라이언트를 만든다. **Authorized redirect URIs**에는 Supabase Google 제공자 설정에 표시되는 콜백 URL(형식 `https://<project-ref>.supabase.co/auth/v1/callback`)을 등록한다.
3. Supabase **Authentication → Sign In / Providers → Google**에 클라이언트 ID와 비밀값을 등록한다. **URL Configuration**의 **Redirect URLs**에는 `https://supabase-family-calendar.oneuleottae.pages.dev/`를 추가한다. 공개 앱 출시 시 `https://oneuleottae.pages.dev/`도 등록한다. Google 동의 화면이 테스트 모드라면 시험할 Google 계정을 테스트 사용자에 추가한다.
4. 기존 가족 구성원이 시험판의 **계정**을 열고, 받을 사람의 Google 이메일을 입력해 초대 링크를 복사한다. 받은 사람은 Safari에서 링크를 열고 해당 Google 계정을 선택한다. 참여 후 **공유 일정 열기**를 눌러 두 계정에서 가상 일정이 보이는지 확인한다.

같은 이메일의 새 링크를 만들면 이전 링크가 무효가 된다. 링크는 3일 동안 한 번 사용할 수 있으며, 서버는 링크 원문 대신 해시를 저장한다. 초대한 사람의 가족 권한을 거두면 그 사람이 발급한 링크도 삭제된다. 기존 가족 구성원은 계속 기존 계정으로 로그인할 수 있다.

## 앱에서 사용할 API

- `family_calendars`에서 로그인한 사용자의 달력 ID를 읽고, `family_calendar_events`에서 해당 달력의 `deleted_at IS NULL`인 일정을 조회한다. 페이지를 나눠 읽을 때는 `event_date, id`로 정렬한다. 반복 일정은 최초 날짜가 조회 기간보다 앞설 수 있으므로 최초 날짜로만 필터링하지 않는다.
- `save_family_calendar_event`에 `p_family_id`, `p_event_id`, `p_expected_revision`, `p_event`를 보낸다. 새 일정에는 앱에서 생성한 UUID와 `null` 버전을 보내고, 편집에는 화면이 마지막으로 읽은 일정의 버전을 보낸다. 저장 응답에는 해당 일정의 새 버전이 포함된다.
- `p_event`에는 `title`, `event_date`, `all_day`, `starts_at`, `ends_at`, `repeat_rule`, `member_slots`, `place`, `note`, `kind`, `reminder_minutes`를 보낸다. 날짜는 `YYYY-MM-DD`, 시간은 `HH:mm`을 사용한다. 종일 일정에는 시간을 `null`로 보낼 수 있다. 기기별 날씨 지역 설정은 일정 공유 범위에 포함하지 않는다. 공유할 일정만 변환하며 기기 백업 전체는 보내지 않는다.
- `delete_family_calendar_event`에 `p_family_id`, `p_event_id`, `p_expected_revision`을 보낸다. 삭제 시 내용은 지워지고 일정 ID와 삭제 정보가 남는다. 같은 ID의 오래된 등록 요청이 일정을 되살리는 것을 막는다.
- 같은 일정이 먼저 수정·삭제됐거나 생성한 UUID가 이미 있으면 `PT409`(HTTP 409)가 반환된다. 해당 일정만 다시 조회한다. 수정 중이었다면 입력 내용을 보존하고, 등록을 재시도한 경우에는 이미 등록된 일정인지 확인한다. 다른 일정을 수정할 때는 각 일정의 버전을 따로 확인한다.
