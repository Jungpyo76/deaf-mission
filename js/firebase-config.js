// Firebase 연결 설정
// ------------------------------------------------------------
// 비어 있으면 "체험 모드"로 동작합니다. 이 모드에서는 데이터가 지금 쓰는 기기(브라우저)에만 저장됩니다.
// 봉사자들과 함께 쓰려면 README.md의 "Firebase 연결하기"를 따라
// Firebase 콘솔에서 받은 값을 아래에 붙여 넣으세요.
// (이 값들은 공개되어도 괜찮은 값입니다. 데이터는 Firestore 보안 규칙으로 보호됩니다.)

export const firebaseConfig = {
  apiKey: "AIzaSyBN0uO5b-zDBq-9VCUk-Lvzz7-vggB0T60",
  authDomain: "deaf-mission.firebaseapp.com",
  projectId: "deaf-mission",
  storageBucket: "deaf-mission.firebasestorage.app",
  messagingSenderId: "481484416049",
  appId: "1:481484416049:web:58f3e68af6405de9762110",
};

// 휴대폰 알림(웹 푸시)용 공개 키 — Firebase 콘솔 → 프로젝트 설정 → 클라우드 메시징 → 웹 푸시 인증서 → "키 쌍 생성"
// 비어 있으면 앱 안 알림만 동작합니다.
export const vapidKey = "BFYDg74Y1D6KJBcQRQFdTMeld4BXDAo8JPET6pHQHp_fpZWNzVP2EHYqVwW0mhgxyijX7MHhgNyb6GuUwSlzrRI";
