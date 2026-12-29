package com.trindade.app.notifications

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.trindade.app.network.NotificationItemDto
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

@HiltViewModel
class NotificationsViewModel @Inject constructor(
    private val repository: NotificationsRepository,
) : ViewModel() {

    data class UiState(
        val loading: Boolean = false,
        val items: List<NotificationItemDto> = emptyList(),
        val unreadCount: Int = 0,
        val canLoadMore: Boolean = false,
        val failed: Boolean = false,
    )

    private val _state = MutableStateFlow(UiState())
    val state: StateFlow<UiState> = _state.asStateFlow()

    fun load() {
        _state.update { it.copy(loading = true, failed = false) }
        viewModelScope.launch {
            // Abrir el centro también es un sondeo: lo nuevo entra y publica según política.
            repository.poll()
            val page = repository.loadCenter(beforeId = null, limit = PAGE_SIZE)
            _state.update {
                it.copy(
                    loading = false,
                    items = page ?: it.items,
                    unreadCount = repository.unreadCount.value,
                    canLoadMore = (page?.size ?: 0) >= PAGE_SIZE,
                    failed = page == null,
                )
            }
        }
    }

    fun loadMore() {
        val current = _state.value
        if (current.loading || !current.canLoadMore) return
        val beforeId = current.items.minOfOrNull { it.id } ?: return
        _state.update { it.copy(loading = true) }
        viewModelScope.launch {
            val page = repository.loadCenter(beforeId = beforeId, limit = PAGE_SIZE)
            _state.update {
                it.copy(
                    loading = false,
                    items = if (page == null) it.items else (it.items + page).distinctBy { item -> item.id },
                    unreadCount = repository.unreadCount.value,
                    canLoadMore = (page?.size ?: 0) >= PAGE_SIZE,
                    failed = page == null && it.items.isEmpty(),
                )
            }
        }
    }

    fun markAllRead() {
        viewModelScope.launch {
            if (repository.markAllRead()) load()
        }
    }

    /** Al tocar un aviso: marcarlo leído y devolverlo para que la ruta navegue a su registro. */
    fun onItemClick(item: NotificationItemDto, onNavigate: (NotificationItemDto) -> Unit) {
        viewModelScope.launch {
            repository.markRead(item.id)
            val fresh = repository.findCached(item.id) ?: item
            _state.update { state ->
                state.copy(
                    items = state.items.map { if (it.id == item.id) fresh else it },
                    unreadCount = repository.unreadCount.value,
                )
            }
            onNavigate(item)
        }
    }

    companion object {
        const val PAGE_SIZE = 50
    }
}
