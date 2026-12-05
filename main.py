import json
import math
import random
from datetime import datetime
from pathlib import Path


DATA_FILE = Path(__file__).resolve().with_name("study_data.json")
WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"]
EMPTY_DATA = {
    "schedule": [],
    "study_sessions": [],
    "procrastination": [],
    "deadlines": [],
}
ANSI_RED = "\033[91m"
ANSI_RESET = "\033[0m"


class DataFileError(Exception):
    """저장 파일을 안전하게 읽거나 쓸 수 없을 때 발생합니다."""


def load_data():
    if not DATA_FILE.exists():
        save_data(EMPTY_DATA)
        return {key: list(value) for key, value in EMPTY_DATA.items()}

    try:
        with DATA_FILE.open("r", encoding="utf-8") as file:
            data = json.load(file)
    except (OSError, json.JSONDecodeError) as error:
        raise DataFileError(
            f"{DATA_FILE.name} 파일을 읽을 수 없습니다. "
            "파일을 확인하거나 백업한 뒤 다시 실행해 주세요."
        ) from error

    if not isinstance(data, dict) or any(
        not isinstance(data.get(key), list)
        for key in ("schedule", "study_sessions", "procrastination")
    ):
        raise DataFileError(
            f"{DATA_FILE.name}의 데이터 구조가 올바르지 않습니다. "
            "기존 파일을 수정하거나 백업한 뒤 다시 실행해 주세요."
        )
    if "deadlines" not in data:
        data["deadlines"] = []
    if not isinstance(data["deadlines"], list):
        raise DataFileError(
            f"{DATA_FILE.name}의 데드라인 데이터 형식이 올바르지 않습니다."
        )
    try:
        for item in data["schedule"]:
            datetime.strptime(item["start"], "%H:%M")
            datetime.strptime(item["end"], "%H:%M")
            if (
                not isinstance(item["id"], int)
                or not isinstance(item["subject"], str)
                or (
                    "location" in item
                    and not isinstance(item["location"], str)
                )
                or item["weekday"] not in WEEKDAYS
                or item["start"] >= item["end"]
            ):
                raise ValueError
        for item in data["study_sessions"]:
            start = datetime.strptime(item["start"], "%Y-%m-%d %H:%M")
            end = datetime.strptime(item["end"], "%Y-%m-%d %H:%M")
            if (
                not isinstance(item["id"], int)
                or not isinstance(item["subject"], str)
                or not isinstance(item["session_minutes"], int)
                or not isinstance(item["focused_minutes"], int)
                or not isinstance(item["density"], (int, float))
                or item["session_minutes"] <= 0
                or not 0 <= item["focused_minutes"] <= item["session_minutes"]
                or int((end - start).total_seconds() // 60)
                != item["session_minutes"]
                or item["density"]
                != density_score(item["focused_minutes"], item["session_minutes"])
            ):
                raise ValueError
        for item in data["procrastination"]:
            datetime.strptime(item["date"], "%Y-%m-%d")
            if not isinstance(item["task"], str) or not isinstance(
                item["reason"], str
            ):
                raise ValueError
        deadline_ids = set()
        for item in data["deadlines"]:
            deadline_id = item["id"]
            due = item["due"]
            if not isinstance(due, str):
                raise ValueError
            due_datetime = datetime.strptime(
                due.replace("T", " "), "%Y-%m-%d %H:%M"
            )
            if "start" in item:
                start = item["start"]
                if not isinstance(start, str):
                    raise ValueError
                start_datetime = datetime.strptime(
                    start.replace("T", " "), "%Y-%m-%d %H:%M"
                )
                if start_datetime >= due_datetime:
                    raise ValueError
            if (
                not isinstance(deadline_id, int)
                or deadline_id in deadline_ids
                or not isinstance(item["task"], str)
                or not item["task"].strip()
                or not isinstance(item["subject"], str)
                or item["priority"] not in ("normal", "high")
                or not isinstance(item["completed"], bool)
            ):
                raise ValueError
            deadline_ids.add(deadline_id)
    except (KeyError, TypeError, ValueError) as error:
        raise DataFileError(
            f"{DATA_FILE.name}에 올바르지 않은 기록이 있습니다. "
            "기존 파일을 수정하거나 백업한 뒤 다시 실행해 주세요."
        ) from error
    return data


def save_data(data):
    temporary_file = DATA_FILE.with_name(DATA_FILE.name + ".tmp")
    try:
        with temporary_file.open("w", encoding="utf-8") as file:
            json.dump(data, file, ensure_ascii=False, indent=2)
            file.write("\n")
        temporary_file.replace(DATA_FILE)
    except OSError as error:
        raise DataFileError(
            f"{DATA_FILE.name} 파일을 저장할 수 없습니다: {error}"
        ) from error


def next_id(items):
    return max((item.get("id", 0) for item in items), default=0) + 1


def ask_nonempty(prompt):
    while True:
        value = input(prompt).strip()
        if value:
            return value
        print("빈 값은 입력할 수 없습니다.")


def ask_date(prompt):
    while True:
        value = input(prompt).strip()
        try:
            return datetime.strptime(value, "%Y-%m-%d").date()
        except ValueError:
            print("날짜를 YYYY-MM-DD 형식으로 입력해 주세요. 예: 2026-12-03")


def ask_time(prompt):
    while True:
        value = input(prompt).strip()
        try:
            return datetime.strptime(value, "%H:%M").time()
        except ValueError:
            print("시간을 HH:MM 형식으로 입력해 주세요. 예: 09:30")


def ask_datetime(prompt):
    while True:
        value = input(prompt).strip()
        try:
            return datetime.strptime(value, "%Y-%m-%d %H:%M")
        except ValueError:
            print(
                "날짜와 시간을 YYYY-MM-DD HH:MM 형식으로 입력해 주세요. "
                "예: 2026-12-03 09:30"
            )


def ask_positive_minutes(prompt):
    while True:
        value = input(prompt).strip()
        try:
            minutes = int(value)
            if minutes > 0:
                return minutes
        except ValueError:
            pass
        print("1 이상의 정수(분)를 입력해 주세요.")


def ask_nonnegative_minutes(prompt):
    while True:
        value = input(prompt).strip()
        try:
            minutes = int(value)
            if minutes >= 0:
                return minutes
        except ValueError:
            pass
        print("0 이상의 정수(분)를 입력해 주세요.")


def choose_weekday(prompt="요일 (월/화/수/목/금/토/일): "):
    while True:
        value = input(prompt).strip()
        if value in WEEKDAYS:
            return value
        print("요일은 월, 화, 수, 목, 금, 토, 일 중에서 입력해 주세요.")


def schedule_overlaps(schedule, weekday, start, end, exclude_id=None):
    for item in schedule:
        if item.get("id") == exclude_id or item.get("weekday") != weekday:
            continue
        if start < item["end"] and item["start"] < end:
            return item
    return None


def show_schedule_items(items):
    if not items:
        print("등록된 시간표가 없습니다.")
        return
    for item in sorted(items, key=lambda row: (row["start"], row["end"])):
        print(
            f"번호 {item['id']}: {item['start']}~{item['end']} "
            f"{item['subject']}"
            f"{' | ' + item['location'] if item.get('location') else ''}"
        )


def add_schedule(data):
    subject = ask_nonempty("과목: ")
    location = input("강의실·위치 (선택, 예: 공학관 301호): ").strip()
    weekday = choose_weekday()
    start = ask_time("시작 시간 (HH:MM): ").strftime("%H:%M")
    end = ask_time("종료 시간 (HH:MM): ").strftime("%H:%M")
    if start >= end:
        print("종료 시간은 시작 시간보다 늦어야 합니다.")
        return
    conflict = schedule_overlaps(data["schedule"], weekday, start, end)
    if conflict:
        print(
            f"기존 일정과 겹칩니다: {conflict['start']}~{conflict['end']} "
            f"{conflict['subject']}"
        )
        return
    data["schedule"].append(
        {
            "id": next_id(data["schedule"]),
            "subject": subject,
            "location": location,
            "weekday": weekday,
            "start": start,
            "end": end,
        }
    )
    save_data(data)
    print("시간표를 등록했습니다.")


def view_schedule(data):
    print("\n1. 오늘 시간표")
    print("2. 요일별 시간표")
    choice = input("선택: ").strip()
    if choice == "1":
        weekday = WEEKDAYS[datetime.now().weekday()]
    elif choice == "2":
        weekday = choose_weekday()
    else:
        print("올바른 메뉴를 선택해 주세요.")
        return
    print(f"\n[{weekday}요일 시간표]")
    show_schedule_items(
        [item for item in data["schedule"] if item["weekday"] == weekday]
    )


def find_item_by_id(items, item_id):
    for item in items:
        if item.get("id") == item_id:
            return item
    return None


def ask_item_id(items, label):
    if not items:
        print(f"등록된 {label}이(가) 없습니다.")
        return None
    show_schedule_items(items)
    while True:
        value = input("번호: ").strip()
        try:
            item_id = int(value)
        except ValueError:
            print("번호는 정수로 입력해 주세요.")
            continue
        if find_item_by_id(items, item_id):
            return item_id
        print("해당 번호를 찾을 수 없습니다.")


def edit_schedule(data):
    item_id = ask_item_id(data["schedule"], "시간표")
    if item_id is None:
        return
    item = find_item_by_id(data["schedule"], item_id)
    subject_input = input(f"과목 [{item['subject']}] (Enter=유지): ").strip()
    subject = subject_input or item["subject"]
    current_location = item.get("location", "")
    location_input = input(
        f"강의실·위치 [{current_location or '미등록'}] "
        "(Enter=유지, -=삭제): "
    ).strip()
    if location_input == "-":
        location = ""
    elif location_input:
        location = location_input
    else:
        location = current_location

    while True:
        weekday_input = input(
            f"요일 [{item['weekday']}] (Enter=유지, 월/화/수/목/금/토/일): "
        ).strip()
        if not weekday_input:
            weekday = item["weekday"]
            break
        if weekday_input in WEEKDAYS:
            weekday = weekday_input
            break
        print("요일은 월, 화, 수, 목, 금, 토, 일 중에서 입력해 주세요.")

    start_input = input(f"시작 시간 [{item['start']}] (Enter=유지): ").strip()
    if start_input:
        while True:
            try:
                start = datetime.strptime(start_input, "%H:%M").strftime("%H:%M")
                break
            except ValueError:
                start_input = input("HH:MM 형식으로 입력해 주세요: ").strip()
    else:
        start = item["start"]
    end_input = input(f"종료 시간 [{item['end']}] (Enter=유지): ").strip()
    if end_input:
        while True:
            try:
                end = datetime.strptime(end_input, "%H:%M").strftime("%H:%M")
                break
            except ValueError:
                end_input = input("HH:MM 형식으로 입력해 주세요: ").strip()
    else:
        end = item["end"]
    if start >= end:
        print("종료 시간은 시작 시간보다 늦어야 합니다.")
        return
    conflict = schedule_overlaps(
        data["schedule"], weekday, start, end, exclude_id=item_id
    )
    if conflict:
        print(
            f"기존 일정과 겹칩니다: {conflict['start']}~{conflict['end']} "
            f"{conflict['subject']}"
        )
        return
    item.update(
        {
            "subject": subject,
            "location": location,
            "weekday": weekday,
            "start": start,
            "end": end,
        }
    )
    save_data(data)
    print("시간표를 수정했습니다.")


def delete_schedule(data):
    item_id = ask_item_id(data["schedule"], "시간표")
    if item_id is None:
        return
    data["schedule"] = [
        item for item in data["schedule"] if item.get("id") != item_id
    ]
    save_data(data)
    print("시간표를 삭제했습니다.")


def schedule_menu(data):
    while True:
        print("\n[시간표]")
        print("1. 등록  2. 조회  3. 수정  4. 삭제  0. 이전 메뉴")
        choice = input("선택: ").strip()
        if choice == "1":
            add_schedule(data)
        elif choice == "2":
            view_schedule(data)
        elif choice == "3":
            edit_schedule(data)
        elif choice == "4":
            delete_schedule(data)
        elif choice == "0":
            return
        else:
            print("올바른 메뉴를 선택해 주세요.")


def density_score(focused_minutes, session_minutes):
    if session_minutes <= 0 or focused_minutes < 0:
        raise ValueError("세션 시간은 양수이고 집중 시간은 0 이상이어야 합니다.")
    score = focused_minutes / session_minutes * 100
    return math.floor(max(0, min(100, score)) * 10 + 0.5) / 10


def add_study_session(data):
    subject = ask_nonempty("과목: ")
    start = ask_datetime("공부 시작 (YYYY-MM-DD HH:MM): ")
    end = ask_datetime("공부 종료 (YYYY-MM-DD HH:MM): ")
    session_minutes = int((end - start).total_seconds() // 60)
    if session_minutes <= 0:
        print("종료 시각은 시작 시각보다 늦어야 합니다.")
        return
    while True:
        focused_minutes = ask_nonnegative_minutes("실제 집중한 시간 (분): ")
        if focused_minutes <= session_minutes:
            break
        print(f"집중 시간은 전체 세션 시간({session_minutes}분)을 넘을 수 없습니다.")

    session = {
        "id": next_id(data["study_sessions"]),
        "subject": subject,
        "start": start.strftime("%Y-%m-%d %H:%M"),
        "end": end.strftime("%Y-%m-%d %H:%M"),
        "session_minutes": session_minutes,
        "focused_minutes": focused_minutes,
        "density": density_score(focused_minutes, session_minutes),
    }
    data["study_sessions"].append(session)
    save_data(data)
    print(f"공부 기록을 저장했습니다. 밀도 점수: {session['density']:.1f}점")


def show_study_records(sessions):
    if not sessions:
        print("해당 조건의 공부 기록이 없습니다.")
        return
    for session in sorted(sessions, key=lambda row: row["start"]):
        print(
            f"번호 {session['id']}: {session['start']}~{session['end']} | "
            f"{session['subject']} | "
            f"집중 {session['focused_minutes']}분 / "
            f"세션 {session['session_minutes']}분 | "
            f"밀도 {session['density']:.1f}점"
        )


def ask_study_session_id(sessions):
    if not sessions:
        print("등록된 공부 기록이 없습니다.")
        return None
    show_study_records(sessions)
    while True:
        value = input("공부 기록 번호: ").strip()
        try:
            session_id = int(value)
        except ValueError:
            print("번호는 정수로 입력해 주세요.")
            continue
        if find_item_by_id(sessions, session_id):
            return session_id
        print("해당 번호를 찾을 수 없습니다.")


def edit_study_session(data):
    session_id = ask_study_session_id(data["study_sessions"])
    if session_id is None:
        return
    session = find_item_by_id(data["study_sessions"], session_id)
    subject_input = input(
        f"과목 [{session['subject']}] (Enter=유지): "
    ).strip()
    subject = subject_input or session["subject"]

    start_input = input(
        f"시작 시각 [{session['start']}] (Enter=유지): "
    ).strip()
    if start_input:
        while True:
            try:
                start = datetime.strptime(start_input, "%Y-%m-%d %H:%M")
                break
            except ValueError:
                start_input = input(
                    "YYYY-MM-DD HH:MM 형식으로 입력해 주세요: "
                ).strip()
    else:
        start = datetime.strptime(session["start"], "%Y-%m-%d %H:%M")

    end_input = input(
        f"종료 시각 [{session['end']}] (Enter=유지): "
    ).strip()
    if end_input:
        while True:
            try:
                end = datetime.strptime(end_input, "%Y-%m-%d %H:%M")
                break
            except ValueError:
                end_input = input(
                    "YYYY-MM-DD HH:MM 형식으로 입력해 주세요: "
                ).strip()
    else:
        end = datetime.strptime(session["end"], "%Y-%m-%d %H:%M")

    session_minutes = int((end - start).total_seconds() // 60)
    if session_minutes <= 0:
        print("종료 시각은 시작 시각보다 늦어야 합니다. 기록을 수정하지 않았습니다.")
        return

    focused_input = input(
        f"집중 시간(분) [{session['focused_minutes']}] (Enter=유지): "
    ).strip()
    if focused_input:
        while True:
            try:
                focused_minutes = int(focused_input)
                if 0 <= focused_minutes <= session_minutes:
                    break
            except ValueError:
                pass
            focused_input = input(
                f"0부터 {session_minutes} 사이의 정수(분)를 입력해 주세요: "
            ).strip()
    else:
        focused_minutes = session["focused_minutes"]
        if focused_minutes > session_minutes:
            print(
                f"현재 집중 시간({focused_minutes}분)이 새 세션 시간보다 깁니다. "
                "집중 시간도 수정해 주세요."
            )
            while True:
                focused_input = input(
                    f"집중 시간 (0~{session_minutes}분): "
                ).strip()
                try:
                    focused_minutes = int(focused_input)
                    if 0 <= focused_minutes <= session_minutes:
                        break
                except ValueError:
                    pass
                print("범위 안의 정수(분)를 입력해 주세요.")

    session.update(
        {
            "subject": subject,
            "start": start.strftime("%Y-%m-%d %H:%M"),
            "end": end.strftime("%Y-%m-%d %H:%M"),
            "session_minutes": session_minutes,
            "focused_minutes": focused_minutes,
            "density": density_score(focused_minutes, session_minutes),
        }
    )
    save_data(data)
    print("공부 기록을 수정했습니다.")


def delete_study_session(data):
    session_id = ask_study_session_id(data["study_sessions"])
    if session_id is None:
        return
    data["study_sessions"] = [
        item for item in data["study_sessions"] if item["id"] != session_id
    ]
    save_data(data)
    print("공부 기록을 삭제했습니다.")


def view_study_records(data):
    print("\n1. 전체 기록  2. 날짜별  3. 과목별")
    choice = input("선택: ").strip()
    sessions = data["study_sessions"]
    if choice == "2":
        target_date = ask_date("조회 날짜 (YYYY-MM-DD): ").isoformat()
        sessions = [item for item in sessions if item["start"][:10] == target_date]
    elif choice == "3":
        subject = ask_nonempty("조회 과목: ")
        sessions = [item for item in sessions if item["subject"] == subject]
    elif choice != "1":
        print("올바른 메뉴를 선택해 주세요.")
        return

    show_study_records(sessions)
    if not sessions:
        return

    totals = {}
    for session in sessions:
        subject_total = totals.setdefault(
            session["subject"], {"focused": 0, "session": 0}
        )
        subject_total["focused"] += session["focused_minutes"]
        subject_total["session"] += session["session_minutes"]

    print("\n[과목별 합계]")
    for subject, total in sorted(totals.items()):
        density = density_score(total["focused"], total["session"])
        print(
            f"{subject}: 집중 {total['focused']}분, 전체 세션 "
            f"{total['session']}분, 누적 밀도 {density:.1f}점"
        )


def study_menu(data):
    while True:
        print("\n[공부 기록]")
        print("1. 기록 추가  2. 기록 조회  3. 기록 수정  4. 기록 삭제  0. 이전 메뉴")
        choice = input("선택: ").strip()
        if choice == "1":
            add_study_session(data)
        elif choice == "2":
            view_study_records(data)
        elif choice == "3":
            edit_study_session(data)
        elif choice == "4":
            delete_study_session(data)
        elif choice == "0":
            return
        else:
            print("올바른 메뉴를 선택해 주세요.")


SUGGESTIONS = {
    "피곤함": [
        "물 한 잔 마시고 5분만 가볍게 시작해 보세요.",
        "오늘 할 일 중 가장 작은 것 하나만 골라 보세요.",
    ],
    "귀찮음": [
        "책상에 앉아 첫 문제만 펼쳐 보세요.",
        "타이머를 5분으로 맞추고 시작해 보세요.",
    ],
    "막막함": [
        "할 일을 5분짜리 첫 단계로 나눠 보세요.",
        "무엇을 모르는지 한 문장으로 적어 보세요.",
    ],
    "기타": [
        "지금 할 수 있는 가장 작은 행동 하나를 정해 보세요.",
        "딱 5분만 시작하고 계속할지는 그때 결정해 보세요.",
    ],
}


def add_procrastination(data):
    task = ask_nonempty("과목 또는 할 일: ")
    reason = ask_nonempty("미룬 이유 태그 (예: 피곤함, 귀찮음, 막막함): ")
    data["procrastination"].append(
        {
            "date": datetime.now().date().isoformat(),
            "task": task,
            "reason": reason,
        }
    )
    save_data(data)
    print("미루기 기록을 저장했습니다.")


def show_procrastination_records(records):
    if not records:
        print("등록된 미루기 기록이 없습니다.")
        return
    for index, record in enumerate(records, start=1):
        print(
            f"번호 {index}: {record['date']} | {record['task']} | "
            f"이유: {record['reason']}"
        )


def ask_procrastination_index(records):
    if not records:
        print("등록된 미루기 기록이 없습니다.")
        return None
    show_procrastination_records(records)
    while True:
        value = input("미루기 기록 번호: ").strip()
        try:
            index = int(value) - 1
        except ValueError:
            print("번호는 정수로 입력해 주세요.")
            continue
        if 0 <= index < len(records):
            return index
        print("해당 번호를 찾을 수 없습니다.")


def view_procrastination_records(data):
    show_procrastination_records(data["procrastination"])


def edit_procrastination(data):
    index = ask_procrastination_index(data["procrastination"])
    if index is None:
        return
    record = data["procrastination"][index]
    task_input = input(
        f"과목 또는 할 일 [{record['task']}] (Enter=유지): "
    ).strip()
    date_input = input(
        f"기록 날짜 [{record['date']}] (Enter=유지): "
    ).strip()
    if date_input:
        while True:
            try:
                date = datetime.strptime(date_input, "%Y-%m-%d").date()
                break
            except ValueError:
                date_input = input(
                    "YYYY-MM-DD 형식으로 입력해 주세요: "
                ).strip()
    else:
        date = datetime.strptime(record["date"], "%Y-%m-%d").date()
    reason_input = input(
        f"이유 태그 [{record['reason']}] (Enter=유지): "
    ).strip()
    record.update(
        {
            "task": task_input or record["task"],
            "date": date.isoformat(),
            "reason": reason_input or record["reason"],
        }
    )
    save_data(data)
    print("미루기 기록을 수정했습니다.")


def delete_procrastination(data):
    index = ask_procrastination_index(data["procrastination"])
    if index is None:
        return
    del data["procrastination"][index]
    save_data(data)
    print("미루기 기록을 삭제했습니다.")


def analyze_procrastination(data):
    records = data["procrastination"]
    if not records:
        print("미루기 기록이 없습니다. 먼저 기록을 추가해 주세요.")
        return

    counts = {}
    for record in records:
        reason = record["reason"]
        counts[reason] = counts.get(reason, 0) + 1

    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    threshold = ranked[min(2, len(ranked) - 1)][1]
    top_reasons = [(reason, count) for reason, count in ranked if count >= threshold]
    print("\n[미루기 이유 TOP 3]")
    previous_count = None
    rank = 0
    for position, (reason, count) in enumerate(top_reasons, start=1):
        if count != previous_count:
            rank = position
        print(f"{rank}. {reason}: {count}회")
        previous_count = count

    suggestions = []
    for reason, _ in top_reasons:
        suggestions.extend(SUGGESTIONS.get(reason, SUGGESTIONS["기타"]))
    print(f"\n오늘의 작은 제안: {random.choice(suggestions)}")


def procrastination_menu(data):
    while True:
        print("\n[미루기 분석]")
        print("1. 미루기 기록 추가  2. 패턴 분석  3. 기록 조회  4. 기록 수정  5. 기록 삭제  0. 이전 메뉴")
        choice = input("선택: ").strip()
        if choice == "1":
            add_procrastination(data)
        elif choice == "2":
            analyze_procrastination(data)
        elif choice == "3":
            view_procrastination_records(data)
        elif choice == "4":
            edit_procrastination(data)
        elif choice == "5":
            delete_procrastination(data)
        elif choice == "0":
            return
        else:
            print("올바른 메뉴를 선택해 주세요.")


def show_deadlines(deadlines, include_completed=True):
    items = [
        item for item in deadlines
        if include_completed or not item["completed"]
    ]
    if not items:
        print("등록된 데드라인이 없습니다.")
        return
    now = datetime.now()
    for item in sorted(items, key=lambda row: row["due"]):
        due = datetime.strptime(
            item["due"].replace("T", " "), "%Y-%m-%d %H:%M"
        )
        start_value = item.get("start")
        start = (
            datetime.strptime(start_value.replace("T", " "), "%Y-%m-%d %H:%M")
            if start_value
            else None
        )
        status = "완료" if item["completed"] else "진행 중"
        if item["completed"]:
            progress_label = "완료"
        elif now >= due:
            progress_label = "기한 지남"
        elif not start:
            progress_label = "기간 설정 필요"
        elif now < start:
            progress_label = "시작 전"
        elif (now - start).total_seconds() / (due - start).total_seconds() >= 2 / 3:
            progress_label = f"{ANSI_RED}기한이 얼마 남지 않았어요{ANSI_RESET}"
        else:
            progress_label = "진행 중"
        priority = "높음" if item["priority"] == "high" else "보통"
        subject = f" | {item['subject']}" if item["subject"] else ""
        period = (
            f"{start.strftime('%Y-%m-%d %H:%M')}~"
            if start
            else "기간 미설정 | "
        )
        print(
            f"번호 {item['id']}: [{status}] {item['task']}{subject} | "
            f"{period}{due.strftime('%Y-%m-%d %H:%M')} | "
            f"{progress_label} | 우선순위 {priority}"
        )


def ask_deadline_id(deadlines):
    if not deadlines:
        print("등록된 데드라인이 없습니다.")
        return None
    show_deadlines(deadlines)
    while True:
        value = input("데드라인 번호: ").strip()
        try:
            deadline_id = int(value)
        except ValueError:
            print("번호는 정수로 입력해 주세요.")
            continue
        if find_item_by_id(deadlines, deadline_id):
            return deadline_id
        print("해당 번호를 찾을 수 없습니다.")


def ask_priority(current="normal"):
    while True:
        prompt = "우선순위 (1. 보통, 2. 높음)"
        if current:
            prompt += f" [{('높음' if current == 'high' else '보통')}, Enter=유지]"
        choice = input(prompt + ": ").strip()
        if not choice and current:
            return current
        if choice == "1":
            return "normal"
        if choice == "2":
            return "high"
        print("1 또는 2를 입력해 주세요.")


def add_deadline(data):
    task = ask_nonempty("할 일: ")
    subject = input("과목 (선택): ").strip()
    while True:
        start = ask_datetime("기간 시작 (YYYY-MM-DD HH:MM): ")
        due = ask_datetime("마감 날짜와 시간 (YYYY-MM-DD HH:MM): ")
        if start < due:
            break
        print("기간 시작은 마감 날짜와 시간보다 앞서야 합니다.")
    priority = ask_priority(current="")
    data["deadlines"].append(
        {
            "id": next_id(data["deadlines"]),
            "task": task,
            "subject": subject,
            "start": start.strftime("%Y-%m-%dT%H:%M"),
            "due": due.strftime("%Y-%m-%dT%H:%M"),
            "priority": priority,
            "completed": False,
        }
    )
    save_data(data)
    print("데드라인을 등록했습니다.")


def edit_deadline(data):
    deadline_id = ask_deadline_id(data["deadlines"])
    if deadline_id is None:
        return
    item = find_item_by_id(data["deadlines"], deadline_id)
    task = input(f"할 일 [{item['task']}] (Enter=유지): ").strip() or item["task"]
    subject_input = input(
        f"과목 [{item['subject'] or '미등록'}] (Enter=유지, -=삭제): "
    ).strip()
    if subject_input == "-":
        subject = ""
    else:
        subject = subject_input or item["subject"]
    current_start = item.get("start")
    current_start_label = (
        current_start.replace("T", " ") if current_start else "기간 미설정"
    )
    start_input = input(
        f"기간 시작 [{current_start_label}] (Enter=유지): "
    ).strip()
    if start_input:
        while True:
            try:
                start = datetime.strptime(start_input, "%Y-%m-%d %H:%M")
                break
            except ValueError:
                start_input = input(
                    "YYYY-MM-DD HH:MM 형식으로 입력해 주세요: "
                ).strip()
    elif current_start:
        start = datetime.strptime(
            current_start.replace("T", " "), "%Y-%m-%d %H:%M"
        )
    else:
        start = None
    due_input = input(
        f"마감 날짜와 시간 [{item['due'].replace('T', ' ')}] "
        "(Enter=유지): "
    ).strip()
    if due_input:
        while True:
            try:
                due = datetime.strptime(due_input, "%Y-%m-%d %H:%M")
                break
            except ValueError:
                due_input = input(
                    "YYYY-MM-DD HH:MM 형식으로 입력해 주세요: "
                ).strip()
    else:
        due = datetime.strptime(
            item["due"].replace("T", " "), "%Y-%m-%d %H:%M"
        )
    if start and start >= due:
        print("기간 시작은 마감 날짜와 시간보다 앞서야 합니다. 수정하지 않았습니다.")
        return
    priority = ask_priority(item["priority"])
    item.update(
        {
            "task": task,
            "subject": subject,
            "due": due.strftime("%Y-%m-%dT%H:%M"),
            "priority": priority,
        }
    )
    if start:
        item["start"] = start.strftime("%Y-%m-%dT%H:%M")
    else:
        item.pop("start", None)
    save_data(data)
    print("데드라인을 수정했습니다.")


def toggle_deadline(data):
    deadline_id = ask_deadline_id(data["deadlines"])
    if deadline_id is None:
        return
    item = find_item_by_id(data["deadlines"], deadline_id)
    item["completed"] = not item["completed"]
    save_data(data)
    print("완료 상태를 변경했습니다.")


def delete_deadline(data):
    deadline_id = ask_deadline_id(data["deadlines"])
    if deadline_id is None:
        return
    data["deadlines"] = [
        item for item in data["deadlines"] if item["id"] != deadline_id
    ]
    save_data(data)
    print("데드라인을 삭제했습니다.")


def deadline_menu(data):
    while True:
        print("\n[데드라인]")
        print("1. 등록  2. 전체 조회  3. 수정  4. 완료 상태 변경  5. 삭제  0. 이전 메뉴")
        choice = input("선택: ").strip()
        if choice == "1":
            add_deadline(data)
        elif choice == "2":
            show_deadlines(data["deadlines"])
        elif choice == "3":
            edit_deadline(data)
        elif choice == "4":
            toggle_deadline(data)
        elif choice == "5":
            delete_deadline(data)
        elif choice == "0":
            return
        else:
            print("올바른 메뉴를 선택해 주세요.")


def main():
    try:
        data = load_data()
    except DataFileError as error:
        print(f"오류: {error}")
        return

    while True:
        print("\n=== 공부 도우미 ===")
        print("1. 시간표")
        print("2. 공부 시간 기록 및 밀도")
        print("3. 미루기 기록 및 패턴 분석")
        print("4. 데드라인")
        print("0. 종료")
        choice = input("선택: ").strip()
        try:
            if choice == "1":
                schedule_menu(data)
            elif choice == "2":
                study_menu(data)
            elif choice == "3":
                procrastination_menu(data)
            elif choice == "4":
                deadline_menu(data)
            elif choice == "0":
                print("공부 도우미를 종료합니다.")
                return
            else:
                print("올바른 메뉴를 선택해 주세요.")
        except DataFileError as error:
            print(f"오류: {error}")


if __name__ == "__main__":
    main()
