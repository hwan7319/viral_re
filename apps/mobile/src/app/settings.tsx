import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

const links = [
  { title: '개인정보처리방침', description: '수집 항목, 보유 기간, 문의처 확인', url: 'https://viral-re.co.kr/privacy' },
  { title: '서비스 소개 및 이용 원칙', description: '바이럴리의 역할과 원본 공고 확인 기준', url: 'https://viral-re.co.kr/about' },
  { title: '데이터 수집 원칙', description: '공고 정보의 수집·표시 기준 확인', url: 'https://viral-re.co.kr/methodology' },
];

export default function SettingsScreen() {
  const openUrl = async (url: string) => {
    if (await Linking.canOpenURL(url)) await Linking.openURL(url);
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} style={styles.backButton} accessibilityRole="button" accessibilityLabel="뒤로가기"><Text style={styles.backText}>‹</Text></Pressable>
        <Text style={styles.headerTitle}>설정</Text>
        <View style={styles.headerSpacer} />
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.sectionTitle}>서비스 정보</Text>
        <View style={styles.card}>
          {links.map((item, index) => <Pressable key={item.title} style={[styles.linkRow, index > 0 && styles.divider]} onPress={() => void openUrl(item.url)} accessibilityRole="link" accessibilityLabel={`${item.title} 열기`}>
            <View style={styles.linkCopy}><Text style={styles.linkTitle}>{item.title}</Text><Text style={styles.linkDescription}>{item.description}</Text></View><Text style={styles.chevron}>›</Text>
          </Pressable>)}
        </View>
        <Text style={styles.sectionTitle}>문의</Text>
        <View style={styles.card}>
          <Pressable style={styles.linkRow} onPress={() => void openUrl('mailto:official@viral-re.com')} accessibilityRole="link" accessibilityLabel="고객 문의 이메일 열기">
            <View style={styles.linkCopy}><Text style={styles.linkTitle}>고객 문의 및 오류 제보</Text><Text style={styles.linkDescription}>official@viral-re.com</Text></View><Text style={styles.chevron}>›</Text>
          </Pressable>
        </View>
        <View style={styles.notice}><Text style={styles.noticeTitle}>공고 정보 안내</Text><Text style={styles.noticeText}>바이럴리는 공개 공고를 비교하기 위한 정보 탐색 서비스입니다. 신청, 선정, 예약과 개인정보 처리는 원본 공고의 운영 주체가 담당하므로 지원 전 원본 내용을 확인해주세요.</Text></View>
        <Text style={styles.version}>바이럴리 앱 1.0.0</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { backgroundColor: '#F8FAFC', flex: 1 },
  header: { alignItems: 'center', backgroundColor: '#FFF', borderBottomColor: '#E2E8F0', borderBottomWidth: 1, flexDirection: 'row', height: 58, justifyContent: 'space-between', paddingHorizontal: 14 },
  backButton: { alignItems: 'center', height: 36, justifyContent: 'center', width: 36 },
  backText: { color: '#172554', fontSize: 34, fontWeight: '300', lineHeight: 36 },
  headerTitle: { color: '#172554', fontSize: 16, fontWeight: '800' },
  headerSpacer: { width: 36 },
  content: { padding: 20 },
  sectionTitle: { color: '#64748B', fontSize: 12, fontWeight: '800', letterSpacing: 0.2, marginBottom: 9, marginTop: 14 },
  card: { backgroundColor: '#FFF', borderColor: '#E2E8F0', borderRadius: 15, borderWidth: 1, overflow: 'hidden' },
  linkRow: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', minHeight: 74, paddingHorizontal: 16 },
  divider: { borderTopColor: '#EEF2F7', borderTopWidth: 1 },
  linkCopy: { flex: 1, paddingRight: 12 },
  linkTitle: { color: '#172554', fontSize: 15, fontWeight: '800' },
  linkDescription: { color: '#64748B', fontSize: 12, lineHeight: 18, marginTop: 4 },
  chevron: { color: '#94A3B8', fontSize: 24, fontWeight: '300' },
  notice: { backgroundColor: '#EEF2FF', borderRadius: 15, marginTop: 28, padding: 16 },
  noticeTitle: { color: '#3730A3', fontSize: 14, fontWeight: '800' },
  noticeText: { color: '#4338CA', fontSize: 13, lineHeight: 20, marginTop: 8 },
  version: { color: '#94A3B8', fontSize: 12, marginTop: 30, textAlign: 'center' },
});
